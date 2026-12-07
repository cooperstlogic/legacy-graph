// src/api/versioning.ts — route helpers for optimistic concurrency (SPECIFICATION.md §5.5)
import type { FastifyReply, FastifyRequest } from 'fastify';
import * as path from 'path';
import type { GraphEngine } from '../core/GraphEngine';
import { readVersioned, quoteVersion, contentVersion } from '../core/EditCoordinator';
import { dumpYaml, loadYaml } from '../core/yaml';
import { toSlimPerson, type Person, type SlimPerson } from '../schemas/PersonSchema';
import type { AppServices } from './types';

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
 * `version` is null when the file cannot be read. Returns null for unknown people.
 */
export async function loadFullPerson(
    graphEngine: GraphEngine,
    dataDir: string,
    id: string,
): Promise<{ person: Person; slim: SlimPerson; version: string | null } | null> {
    const graph = graphEngine.getGraph();
    if (!graph.hasNode(id)) return null;
    const slim = graph.getNodeAttributes(id).data as SlimPerson;
    const filePath = graphEngine.getFilePathForPerson(id) ?? path.join(dataDir, personKey(id));
    const file = await readVersioned(dataDir, filePath);
    let heavy: { scrapbook_md?: string; _gedcom?: Person['_gedcom'] } = {};
    if (file) {
        try {
            const raw = loadYaml(file.content);
            if (raw && typeof raw === 'object') heavy = raw as typeof heavy;
        } catch { /* unreadable YAML: no heavy fields */ }
    }
    const person: Person = {
        ...slim,
        scrapbook_md: heavy.scrapbook_md ?? '',
        _gedcom: heavy._gedcom,
    };
    return { person, slim, version: file?.version ?? null };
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

/**
 * Write a full person to its file (the caller holds its lock), update the graph, and record
 * the writer. The graph node must exist. Returns the new version.
 */
export async function writePersonFile(
    services: Pick<AppServices, 'graphEngine' | 'txManager' | 'editCoordinator' | 'dataDir'>,
    id: string,
    oldSlim: SlimPerson | null,
    person: Person,
    username: string | null,
): Promise<string> {
    const { graphEngine, txManager, editCoordinator, dataDir } = services;
    const relativePath = personFilePath(graphEngine, dataDir, id);
    const primaryName = person.names?.[0];
    const label = primaryName ? `${primaryName.first} ${primaryName.last}` : id;
    const text = dumpYaml(person);
    await txManager.writeFile(relativePath, text, label);
    const version = contentVersion(text);
    editCoordinator.recordWrite(personKey(id), version, username);

    const newSlim = toSlimPerson(person);
    graphEngine.getGraph().setNodeAttribute(id, 'data', newSlim);
    graphEngine.applyWriteSideEffects(id, oldSlim, newSlim, person.scrapbook_md || '');
    return version;
}
