// src/api/personWrites.ts — write a person together with their partners' copies of shared
// marriage and divorce events (SPECIFICATION.md §5.5 Couple events)
import type { AppServices } from './types';
import type { Person, SlimPerson } from '../schemas/PersonSchema';
import { PersonSchema } from '../schemas/PersonSchema';
import { currentWriteContext, type OperationHint } from '../core/writeContext';
import { partnersTouched, syncCoupleEvents, isCoupleEvent } from '../core/coupleEvents';
import { PERSON_FILE_UNREADABLE, loadFullPerson, personKey, updatePersonHint, writePersonFile } from './versioning';
import type Graph from 'graphology';

type Services = Pick<AppServices, 'graphEngine' | 'txManager' | 'editCoordinator' | 'dataDir'>;

/** A partner's file could not be read, so their copy can't be changed without losing the rest of it. */
export class PartnerUnreadableError extends Error {
    // For routes that let it reach Fastify's error handler
    readonly statusCode = 409;
    readonly code = 'PERSON_FILE_UNREADABLE';
    constructor(public readonly personId: string) {
        super(`The file of a partner (${personId}) could not be read; fix or restore it before editing`);
    }
}

/** Thrown before anything is written when the change also needs these people's locks. */
class NeedsLocks extends Error {
    constructor(public readonly ids: string[]) { super('more locks needed'); }
}

/** Must be passed on by a `catch` around `write`: `withPersonLock` runs its function again. */
export const isLockRetry = (error: unknown): boolean => error instanceof NeedsLocks;

/** `409` body for a save that would have to change an unreadable partner's file. */
export const partnerUnreadable = (error: PartnerUnreadableError) => ({ ...PERSON_FILE_UNREADABLE, error: error.message, people: [error.personId] });

/** `_also_changed` for a response: the partners a write changed, absent when there were none. */
export const alsoChanged = (written: { alsoChanged: string[] }) =>
    written.alsoChanged.length > 0 ? { _also_changed: written.alsoChanged } : {};

export type WriteWithPartners = (
    oldSlim: SlimPerson | null, person: Person, username: string | null, hint?: OperationHint,
) => Promise<{ person: Person; version: string; alsoChanged: string[] }>;

/**
 * Run `fn` holding a person's write lock. The `write` it gets writes the person and their
 * partners' copies. When those need more locks, all are let go and `fn` runs again holding
 * them, taken in id order so that two saves can't wait for each other: `fn` must change
 * nothing before it calls `write`.
 */
export async function withPersonLock<T>(services: Services, id: string, fn: (write: WriteWithPartners) => Promise<T>): Promise<T> {
    let held = new Set([id]);
    for (;;) {
        const locked = held;
        try {
            const run = [...locked].sort().reduceRight<() => Promise<T>>(
                (inner, key) => () => services.editCoordinator.runExclusive(personKey(key), inner),
                () => fn((oldSlim, person, username, hint) => writeWithPartners(services, locked, id, oldSlim, person, username, hint)),
            );
            return await run();
        } catch (error) {
            if (!(error instanceof NeedsLocks)) throw error;
            held = new Set([...held, ...error.ids]);
        }
    }
}

async function writeWithPartners(
    services: Services, locked: ReadonlySet<string>, id: string,
    oldSlim: SlimPerson | null, input: Person, username: string | null, hint?: OperationHint,
): ReturnType<WriteWithPartners> {
    const { graphEngine, dataDir } = services;
    const parsed = PersonSchema.parse(input);
    const before = oldSlim?.events ?? [];
    const graph = graphEngine.getGraph();
    const touched = partnersTouched(before, parsed.events)
        .filter(p => p !== id && graph.hasNode(p) && graph.getNodeAttribute(p, 'type') === 'person');
    const missing = touched.filter(p => !locked.has(p));
    if (missing.length > 0) throw new NeedsLocks(missing);

    const current = new Map<string, { person: Person; slim: SlimPerson }>();
    for (const partnerId of touched) {
        const loaded = await loadFullPerson(graphEngine, dataDir, partnerId);
        if (!loaded) continue;
        if (!loaded.heavyLoaded) throw new PartnerUnreadableError(partnerId);
        current.set(partnerId, loaded);
    }
    const synced = syncCoupleEvents(before, parsed, new Map([...current].map(([key, { person }]) => [key, person])));
    // One request, one operation: the partner's file is part of the edit of this person
    const why = hint ?? currentWriteContext()?.hint ?? updatePersonHint(oldSlim, synced.person);
    const now = new Date().toISOString();

    // The person last: if that write fails, the partners are put back and nothing has changed
    const written: Person[] = [];
    try {
        for (const partner of synced.partners) {
            await writePersonFile(services, partner.id, current.get(partner.id)!.slim, { ...partner, last_modified: now }, username, why);
            written.push(partner);
        }
        const version = await writePersonFile(services, id, oldSlim, synced.person, username, why);
        return { person: synced.person, version, alsoChanged: written.map(p => p.id) };
    } catch (error) {
        for (const partner of written) {
            const old = current.get(partner.id)!;
            const slim = graph.hasNode(partner.id) ? graph.getNodeAttribute(partner.id, 'data') as SlimPerson : null;
            try {
                await writePersonFile(services, partner.id, slim, old.person, username, why);
            } catch (undoError) {
                console.error(`[API] Could not put ${partner.id} back after a failed save of ${id}:`, undoError);
            }
        }
        throw error;
    }
}

/**
 * Why a save's links to other people can't be true, or null. Only what the save adds or
 * changes counts, so someone who already has such an event can still be edited.
 */
export function impossibleLink(graph: Graph, before: SlimPerson | null, after: Person): string | null {
    const parents = after.relationships.parents.map(p => p.id);
    if (parents.includes(after.id)) return 'A person cannot be their own parent';
    if (new Set(parents).size !== parents.length) return 'The same parent is listed twice';
    const partnerBefore = new Map((before?.events ?? []).filter(isCoupleEvent).map(e => [e.id, e.partner_id]));
    for (const event of after.events.filter(isCoupleEvent)) {
        if (partnerBefore.get(event.id) === event.partner_id) continue;
        if (event.partner_id === after.id) return 'A person cannot be their own partner';
        if (!graph.hasNode(event.partner_id) || graph.getNodeAttribute(event.partner_id, 'type') !== 'person') {
            return 'The partner of a marriage or divorce does not exist';
        }
    }
    return null;
}
