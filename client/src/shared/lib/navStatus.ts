// The navigation's system status indicator (SPECIFICATION.md §6.2.2).

export type StatusState = 'ready' | 'loading' | 'error';

export interface NavStatus {
    state: StatusState;
    /** The state in words: the StatusDot's accessible name. */
    label: string;
    /** "162 people", once the graph is ready and the count is known. */
    count: string | null;
}

/** What the indicator shows, from the system status query and the people count (GET /api/stats).
 *  The server's hydrationState is 'loading' or 'ready'; an error is a status it can't fetch. */
export function navStatus(
    status: { isLoading?: boolean; isError?: boolean; hydrationState?: string },
    peopleCount: number | undefined,
): NavStatus {
    if (status.isError) return { state: 'error', label: 'Offline', count: null };
    if (status.isLoading) return { state: 'loading', label: 'Connecting…', count: null };
    if (status.hydrationState === 'ready') {
        const count = peopleCount === undefined ? null
            : `${peopleCount.toLocaleString('en-US')} ${peopleCount === 1 ? 'person' : 'people'}`;
        return { state: 'ready', label: 'Ready', count };
    }
    return { state: 'loading', label: 'Loading', count: null };
}
