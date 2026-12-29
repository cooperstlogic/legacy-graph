// src/api/versioning.ts — route helpers for optimistic concurrency (SPECIFICATION.md §5.5)
import type { FastifyReply, FastifyRequest } from 'fastify';
import * as path from 'path';
import type { GraphEngine } from '../core/GraphEngine';
import { readVersioned, quoteVersion, contentVersion } from '../core/EditCoordinator';
import { dumpYaml, loadYaml } from '../core/yaml';
import { PersonSchema, toSlimPerson, type Person, type SlimPerson } from '../schemas/PersonSchema';
import type { AppServices } from './types';
import { currentWriteContext, type OperationHint } from '../core/writeContext';

/** A person's display name: the primary (else first) name, or the id. */
export function personDisplayName(person: Pick<SlimPerson, 'id' | 'names'>): string {
    const name = person.names?.find(n => n.primary) ?? person.names?.[0];
    const full = name ? [name.first, name.last].filter(Boolean).join(' ').trim() : '';
    return full || person.id;
}

/** Birth year from the birth event's sort date (else its date), or null. */
export function personBirthYear(person: Pick<SlimPerson, 'events'>): string | null {
    const birth = person.events?.find(e => e.type === 'birth');
    const match = (birth?.sort_date || birth?.date || '').match(/\b(\d{4})\b/);
    return match ? match[1] : null;
}

/** Fields whose content differs between two versions of a person (for commit messages). */
const TRACKED_FIELDS = ['names', 'sex', 'tags', 'relationships', 'events', 'assets'] as const;
export function changedPersonFields(before: SlimPerson | null, after: Person): string[] {
    if (!before) return [];
    const changed: string[] = TRACKED_FIELDS.filter(field =>
        JSON.stringify((before as Record<string, unknown>)[field] ?? null)
        !== JSON.stringify((after as Record<string, unknown>)[field] ?? null));
    // Absent means not private, so only a real change of the flag counts
    if ((before.private === true) !== (after.private === true)) changed.push('private');
    return changed;
}

/** Lock / last-writer key for a person file (data-relative path, as written by the API). */
export const personKey = (id: string) => path.join('people', `${id}.yaml`);
/** Lock / last-writer key for a story file. */
export const storyKey = (id: string) => path.join('stories', `${id}.md`);

/** Username of the signed-in user, or null when auth is off. */
export function requestUsername(request: FastifyRequest): string | null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- set by the auth guard (registerAuthGuard)
    const user = (request as any).user as { username?: string } | undefined;
    return user?.username ?? null;
}

/** `ETag` for the new version, and `X-Previous-Version` when an existing file was replaced. */
export function setVersionHeaders(reply: FastifyReply, version: string, previous?: string | null): void {
    reply.header('ETag', quoteVersion(version));
    if (previous) reply.header('X-Previous-Version', quoteVersion(previous));
}

/**
 * The full person (slim graph data + heavy fields from disk) and the version of its file.
 * `version` is null when the file cannot be read. `heavyLoaded` is false when the file
 * cannot be read or parsed: `scrapbook_md` and `_gedcom` are then placeholders, so writers
 * must refuse (`PERSON_FILE_UNREADABLE`) rather than overwrite them. Returns null for
 * unknown people.
 */
export async function loadFullPerson(
    graphEngine: GraphEngine,
    dataDir: string,
    id: string,
): Promise<{ person: Person; slim: SlimPerson; version: string | null; heavyLoaded: boolean } | null> {
    const graph = graphEngine.getGraph();
    if (!graph.hasNode(id)) return null;
    const slim = graph.getNodeAttributes(id).data as SlimPerson;
    const filePath = graphEngine.getFilePathForPerson(id) ?? path.join(dataDir, personKey(id));
    const file = await readVersioned(dataDir, filePath);
    let heavy: { scrapbook_md?: string; _gedcom?: Person['_gedcom'] } = {};
    let heavyLoaded = false;
    if (file) {
        try {
            const raw = loadYaml(file.content);
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                heavy = raw as typeof heavy;
                heavyLoaded = true;
            }
        } catch { /* unreadable YAML: no heavy fields */ }
    }
    const person: Person = {
        ...slim,
        scrapbook_md: heavy.scrapbook_md ?? '',
        _gedcom: heavy._gedcom,
    };
    return { person, slim, version: file?.version ?? null, heavyLoaded };
}

/**
 * Data-relative path of a person's file: the file it was loaded from (whose name need not be
 * its id), else `people/<id>.yaml`. Versions are read from this file, so writes must go to it.
 */
export function personFilePath(graphEngine: GraphEngine, dataDir: string, id: string): string {
    const registered = graphEngine.getFilePathForPerson(id);
    if (registered) {
        const relative = path.relative(dataDir, registered);
        if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) return relative;
    }
    return personKey(id);
}

/** `409` body for a write to a person whose file could not be read (see `loadFullPerson`). */
export const PERSON_FILE_UNREADABLE = {
    error: "This person's file could not be read; fix or restore it before editing",
    code: 'PERSON_FILE_UNREADABLE',
} as const;

/** The commit message hint of an edit of a person. */
export function updatePersonHint(before: SlimPerson | null, person: Person): OperationHint {
    return {
        kind: 'update_person',
        subject: personDisplayName(person),
        target: person.id,
        detail: changedPersonFields(before, person).join(', ') || undefined,
    };
}

/**
 * Write a full person to its file (the caller holds its lock), update the graph, and record
 * the writer. The person is parsed with `PersonSchema` first (throws when invalid, before
 * anything is written) and the parsed result is what is written: unknown fields dropped,
 * defaults filled. The graph node must exist. Returns the new version. Only this file: a save
 * that can change marriage or divorce events goes through `withPersonLock` (`personWrites.ts`).
 */
export async function writePersonFile(
    services: Pick<AppServices, 'graphEngine' | 'txManager' | 'editCoordinator' | 'dataDir'>,
    id: string,
    oldSlim: SlimPerson | null,
    input: Person,
    username: string | null,
    hint?: OperationHint,
): Promise<string> {
    const { graphEngine, txManager, editCoordinator, dataDir } = services;
    const person = PersonSchema.parse(input);
    const relativePath = personFilePath(graphEngine, dataDir, id);
    const primaryName = person.names?.[0];
    const label = primaryName ? `${primaryName.first} ${primaryName.last}` : id;
    const text = dumpYaml(person);
    // An edit unless the caller or the route says otherwise (create, upload, restore, ...)
    const why: OperationHint = hint ?? currentWriteContext()?.hint ?? updatePersonHint(oldSlim, person);
    await txManager.writeFile(relativePath, text, label, undefined, why);
    const version = contentVersion(text);
    editCoordinator.recordWrite(personKey(id), version, username);

    const newSlim = toSlimPerson(person);
    graphEngine.getGraph().setNodeAttribute(id, 'data', newSlim);
    graphEngine.applyWriteSideEffects(id, oldSlim, newSlim, person.scrapbook_md || '');
    return version;
}
