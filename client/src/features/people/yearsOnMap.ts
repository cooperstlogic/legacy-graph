interface PlacedEvent { sort_date?: string | null; sort_end_date?: string | null; location?: unknown }

const yearOf = (date: string | null | undefined) => {
    const year = parseInt(date?.slice(0, 4) ?? '', 10);
    return Number.isNaN(year) ? null : year;
};

/** The years of a person's events that the map can show (with a position and a date), or null
 *  when there are none. */
export function yearsOnMap(events: readonly PlacedEvent[]): { from: number; to: number } | null {
    const years = events.flatMap(({ sort_date, sort_end_date, location }) => {
        const place = location as { lat?: unknown; lng?: unknown } | null | undefined;
        const start = yearOf(sort_date);
        if (typeof place?.lat !== 'number' || typeof place.lng !== 'number' || start === null) return [];
        return [start, yearOf(sort_end_date) ?? start];
    });
    return years.length ? { from: Math.min(...years), to: Math.max(...years) } : null;
}
