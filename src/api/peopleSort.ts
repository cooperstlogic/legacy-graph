import type { SlimPerson } from '../schemas/PersonSchema';

/** What GET /api/people sorts by (§5.1): every column of the People page, and the last edit. */
const SORT_FIELDS = ['last_modified', 'name', 'birthDate', 'deathDate', 'tags', 'assetCount'] as const;
export type PeopleSortField = typeof SORT_FIELDS[number];

/** The query's sort field, or the default (last edited) for an absent or unknown one. */
export function parseSortField(sort: string | undefined): PeopleSortField {
    return SORT_FIELDS.find(f => f === sort) ?? 'last_modified';
}

// Ignores case and accents, so "marrowby" sorts with "Marrowby" and "Élan" under E
const collator = new Intl.Collator('en', { sensitivity: 'base' });

type SortKey = string | number | undefined;

/** The value a person sorts by; undefined when there is none. */
function sortKey(person: SlimPerson, assetCount: number, field: PeopleSortField): SortKey {
    switch (field) {
        case 'last_modified': return person.last_modified || undefined;
        // sort_date, not the date as written: "3 MAR 1901" and "about 1799" don't sort as text
        case 'birthDate': return person.events?.find(e => e.type === 'birth')?.sort_date || undefined;
        case 'deathDate': return person.events?.find(e => e.type === 'death')?.sort_date || undefined;
        case 'tags': return person.tags?.join(', ') || undefined;
        case 'assetCount': return assetCount;
        case 'name': return nameKey(person)[0] || undefined;
    }
}

/** Last name then first; someone with a single name sorts by it. */
function nameKey(person: SlimPerson): [string, string] {
    const { first = '', last = '' } = person.names?.[0] ?? {};
    return [last || first, first];
}

/** Text by the collator; counts, and ISO dates and timestamps, by value. */
function compareKeys(a: string | number, b: string | number, field: PeopleSortField): number {
    if (field === 'name' || field === 'tags') return collator.compare(String(a), String(b));
    return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Sorts people by a field. Those without a value come last in either direction. Ties are in
 * name order, then by id, so pages neither repeat nor miss anyone.
 */
export function sortPeople<T extends { person: SlimPerson; assetCount: number }>(
    items: T[], field: PeopleSortField, order: 'asc' | 'desc',
): T[] {
    const direction = order === 'asc' ? 1 : -1;
    return items
        .map(item => ({ item, key: sortKey(item.person, item.assetCount, field), name: nameKey(item.person) }))
        .sort((a, b) => {
            if ((a.key === undefined) !== (b.key === undefined)) return a.key === undefined ? 1 : -1;
            const byKey = a.key !== undefined && b.key !== undefined ? compareKeys(a.key, b.key, field) * direction : 0;
            // The first name follows the direction too when sorting by name
            const nameDirection = field === 'name' ? direction : 1;
            return byKey
                || collator.compare(a.name[0], b.name[0]) * nameDirection
                || collator.compare(a.name[1], b.name[1]) * nameDirection
                || (a.item.person.id < b.item.person.id ? -1 : 1);
        })
        .map(({ item }) => item);
}
