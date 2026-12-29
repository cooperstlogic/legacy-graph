// src/core/coupleEvents.ts — keep a marriage or divorce the same in both files (SPECIFICATION.md §5.5)
//
// The event is stored on both partners. Given one person's events before and after a change,
// `syncCoupleEvents` works out what the partners' copies become. It only computes: the caller
// loads and writes the people (`src/api/personWrites.ts`).
import { isDeepStrictEqual } from 'util';
import type { Person } from '../schemas/PersonSchema';

type PersonEvent = Person['events'][number];
export type CoupleEvent = Extract<PersonEvent, { type: 'marriage' | 'divorce' }>;
/** What of a person the sync reads and changes. */
type Side = Pick<Person, 'id' | 'events' | 'assets' | 'private'>;

export const isCoupleEvent = (e: PersonEvent): e is CoupleEvent => e.type === 'marriage' || e.type === 'divorce';

const same = (a: unknown, b: unknown) => isDeepStrictEqual(a, b);
const sameDate = (a: CoupleEvent, b: CoupleEvent) => a.date === b.date && a.sort_date === b.sort_date;

/** First and last year of an event, or null when it has none. */
function years(e: CoupleEvent): [number, number] | null {
    const year = (...dates: Array<string | null | undefined>) => Number(dates.map(d => d?.match(/\b\d{4}\b/)?.[0]).find(Boolean) ?? NaN);
    const from = year(e.sort_date, e.date);
    if (Number.isNaN(from)) return null;
    const to = year(e.sort_end_date, e.end_date);
    return [from, Number.isNaN(to) ? from : Math.max(from, to)];
}

/** Whether two events can be copies of one: the same type, and years that overlap or aren't known. */
export function canBeSame(a: CoupleEvent, b: CoupleEvent): boolean {
    if (a.type !== b.type) return false;
    const [x, y] = [years(a), years(b)];
    return !x || !y || (x[0] <= y[1] && y[0] <= x[1]);
}

/** The partners whose copies a change from `before` to `after` can touch. */
export function partnersTouched(before: PersonEvent[], after: PersonEvent[]): string[] {
    const was = new Map(before.map(e => [e.id, e]));
    const is = new Map(after.map(e => [e.id, e]));
    const changed = [...before.filter(e => !same(is.get(e.id), e)), ...after.filter(e => !same(was.get(e.id), e))];
    return [...new Set(changed.filter(isCoupleEvent).map(e => e.partner_id))];
}

/**
 * Which of `theirs` is the copy of each of `mine` (event id → event id): the same id, else the
 * same type and date, else the only one of its type left on both sides, unless their years
 * show they are different ones. Files from before the copies were kept in step, and imports,
 * have copies whose ids or dates differ.
 */
export function pair(mine: CoupleEvent[], theirs: CoupleEvent[]): Map<string, string> {
    const pairs = new Map<string, string>();
    const free = new Set(theirs);
    const take = (event: CoupleEvent, copy: CoupleEvent | undefined) => {
        if (!copy) return;
        pairs.set(event.id, copy.id);
        free.delete(copy);
    };
    const unpaired = () => mine.filter(e => !pairs.has(e.id));
    for (const e of unpaired()) take(e, [...free].find(c => c.id === e.id));
    for (const e of unpaired()) take(e, [...free].find(c => c.type === e.type && sameDate(c, e)));
    for (const type of ['marriage', 'divorce'] as const) {
        const left = unpaired().filter(e => e.type === type);
        const copies = [...free].filter(c => c.type === type);
        if (left.length === 1 && copies.length === 1 && canBeSame(left[0], copies[0])) take(left[0], copies[0]);
    }
    return pairs;
}

/** Fields that say one thing together. */
const GROUPS = [['date', 'sort_date', 'end_date', 'sort_end_date'], ['location'], ['site_name'], ['status']];

/**
 * The event as the person and as the partner get it. What this change set goes to both. Of
 * the rest, a gap on one side is filled from the other, and where the two say different things
 * each keeps its own: an edit of something else is no reason to drop either. Both get both
 * descriptions and all files.
 */
function merge(old: CoupleEvent | null, next: CoupleEvent, copy: CoupleEvent): [mine: CoupleEvent, theirs: CoupleEvent] {
    type Fields = Record<string, unknown>;
    const [was, now, other] = [old, next, copy] as [Fields | null, Fields, Fields];
    const [mine, theirs]: Fields[] = [{ ...next }, { ...next, partner_id: copy.partner_id }];
    const take = (to: Fields, from: Fields, group: string[]) => {
        for (const field of group) {
            if (from[field] === undefined) delete to[field]; else to[field] = from[field];
        }
    };
    for (const group of GROUPS) {
        const changed = was !== null && group.some(f => !same(was[f], now[f]));
        if (changed || !group.some(f => other[f])) continue;
        take(theirs, other, group);
        if (!group.some(f => now[f])) take(mine, other, group);
    }
    const [text, theirText] = [next.description ?? '', copy.description ?? ''];
    if (theirText && theirText !== (old?.description ?? '') && !text.includes(theirText)) {
        mine.description = theirs.description = text ? `${text}\n\n${theirText}` : theirText;
    }
    const known = new Set([...next.assets, ...old?.assets ?? []]);
    mine.assets = theirs.assets = [...next.assets, ...copy.assets.filter(f => !known.has(f))];
    return [mine as CoupleEvent, theirs as CoupleEvent];
}

/**
 * A person's files with those of an event that came from their partner. A private partner's
 * are left out: linked to a public person, they would show once taken off the private one.
 */
const withFiles = (to: Side, from: Side, files: string[]) =>
    (from.private && !to.private ? to.assets : [...to.assets, ...files.filter(f => !to.assets.includes(f))]);

/**
 * Apply a change of one person's events to the partners' copies. `partners` holds the current
 * people of `partnersTouched` (a missing one is skipped). Returns the person, whose event may
 * have gained what only the partner's copy had, and the partners that changed. When an event
 * is removed, a partner's copy that `keep` holds on to stays.
 */
export function syncCoupleEvents<P extends Side, Q extends Side>(
    before: PersonEvent[], after: P, partners: ReadonlyMap<string, Q>,
    keep: (partnerId: string, copy: CoupleEvent) => boolean = () => false,
): { person: P; partners: Q[] } {
    let person = after;
    const changed: Q[] = [];

    for (const [partnerId, original] of partners) {
        let partner = original;
        const naming = (events: PersonEvent[], id: string) => events.filter(isCoupleEvent).filter(e => e.partner_id === id);
        const was = naming(before, partnerId);
        const is = naming(person.events, partnerId);
        const theirs = naming(original.events, person.id);
        const pairs = pair(was, theirs);
        const paired = new Set(pairs.values());
        const free = theirs.filter(c => !paired.has(c.id));
        const oldById = new Map(was.map(e => [e.id, e]));
        const newIds = new Set(is.map(e => e.id));

        // An event taken out while the same one comes in under another id (a restore, when it was
        // entered anew since) is a change of that event
        const gone = was.filter(e => !newIds.has(e.id));
        const added = is.filter(e => !oldById.has(e.id));
        for (const next of added) {
            const candidates = gone.filter(e => canBeSame(e, next));
            const old = candidates.find(e => sameDate(e, next)) ?? (candidates.length === 1 ? candidates[0] : undefined);
            if (!old) continue;
            gone.splice(gone.indexOf(old), 1);
            oldById.set(next.id, old);
            const copyId = pairs.get(old.id);
            if (copyId) pairs.set(next.id, copyId);
        }

        const removed = new Set(gone.map(e => pairs.get(e.id)));
        partner = { ...partner, events: partner.events.filter(e => !removed.has(e.id) || (isCoupleEvent(e) && keep(partnerId, e))) };

        for (const next of is) {
            const old = oldById.get(next.id) ?? null;
            if (old && same(old, next)) continue;
            let copyId = pairs.get(next.id);
            if (!copyId) {
                const ofType = free.filter(c => c.type === next.type);
                const candidates = ofType.filter(c => canBeSame(c, next));
                copyId = (ofType.find(c => c.id === next.id) ?? ofType.find(c => sameDate(c, next))
                    ?? (candidates.length === 1 ? candidates[0] : undefined))?.id;
                // Not clear which is the copy of an event that was already here: leave them
                if (!copyId && old && ofType.length > 0) continue;
                if (copyId) free.splice(free.findIndex(c => c.id === copyId), 1);
            }
            const copy = theirs.find(c => c.id === copyId);
            const [event, theirEvent] = copy ? merge(old, next, copy) : [next, { ...next, partner_id: person.id }];
            person = {
                ...person,
                events: person.events.map(e => e === next ? event : e),
                assets: withFiles(person, partner, event.assets.filter(f => !next.assets.includes(f))),
            };
            partner = {
                ...partner,
                events: copy ? partner.events.map(e => e.id === copy.id ? theirEvent : e) : [...partner.events, theirEvent],
                assets: withFiles(partner, person, event.assets),
            };
        }
        if (!same(partner, original)) changed.push(partner);
    }
    return { person, partners: changed };
}
