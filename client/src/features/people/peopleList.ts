import type { Breakpoint } from '@/shared/lib/breakpoint';

// The People list's sorts and columns by width (SPECIFICATION.md §6.6).

export type SortField = 'last_modified' | 'name' | 'birthDate' | 'deathDate' | 'tags' | 'assetCount';
export type SortOrder = 'asc' | 'desc';

export const SORTS: ReadonlyArray<{ key: SortField; label: string }> = [
    { key: 'last_modified', label: 'Last edited' },
    { key: 'name', label: 'Name' },
    { key: 'birthDate', label: 'Born' },
    { key: 'deathDate', label: 'Died' },
    { key: 'tags', label: 'Tags' },
    { key: 'assetCount', label: 'Assets' },
];

/** The table's columns after the avatar. Phones have cards instead of a table. */
const COLUMNS: Record<Breakpoint, readonly SortField[]> = {
    mobile: [],
    tablet: ['name', 'birthDate', 'deathDate'],
    desktop: ['name', 'birthDate', 'deathDate', 'tags', 'assetCount'],
};

export const columnSorts = (breakpoint: Breakpoint) => SORTS.filter(s => COLUMNS[breakpoint].includes(s.key));

/** The sorts without a column heading to click, which are chips in the toolbar instead. */
export const chipSorts = (breakpoint: Breakpoint) => SORTS.filter(s => !COLUMNS[breakpoint].includes(s.key));

/** The direction a sort starts in: newest edit and most assets first, otherwise ascending. */
export function firstOrder(field: SortField): SortOrder {
    return field === 'last_modified' || field === 'assetCount' ? 'desc' : 'asc';
}

/**
 * The one grid that the headings, the loading rows and the rows share, so their columns line up.
 * Name has a minimum width; the other tracks can shrink to nothing, so they give way first.
 */
export const TABLE_GRID: Record<Exclude<Breakpoint, 'mobile'>, string> = {
    tablet: 'grid items-center gap-3 px-3 grid-cols-[2rem_minmax(14rem,1fr)_minmax(0,8.5rem)_minmax(0,8.5rem)]',
    desktop: 'grid items-center gap-3 px-3 grid-cols-[2rem_minmax(14rem,2fr)_minmax(0,8.5rem)_minmax(0,8.5rem)_minmax(0,1fr)_minmax(0,4.5rem)]',
};

/** A card's birth and death dates on one line. */
export function lifespan(birth: string | null | undefined, death: string | null | undefined): string {
    if (birth && death) return `${birth} – ${death}`;
    if (birth) return `b. ${birth}`;
    if (death) return `d. ${death}`;
    return '—';
}
