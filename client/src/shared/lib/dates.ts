/** The (first) year in a date as written ("2 MAY 1928", "about 980"), or null. */
export function yearOf(date: string | null | undefined): string | null {
    return date?.match(/\d{3,4}/)?.[0] ?? null;
}
