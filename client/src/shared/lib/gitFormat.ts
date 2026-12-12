// Formatting helpers for the git history & recovery UI (SPECIFICATION.md §6.12).

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 365 * 86_400_000],
    ['month', 30 * 86_400_000],
    ['week', 7 * 86_400_000],
    ['day', 86_400_000],
    ['hour', 3_600_000],
    ['minute', 60_000],
];

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

/** "5 minutes ago", "yesterday"; "just now" under a minute (or slightly in the future). */
export function relativeTime(timestamp: number, now: number = Date.now()): string {
    const elapsed = now - timestamp;
    if (elapsed < 60_000) return 'just now';
    for (const [unit, ms] of UNITS) {
        if (elapsed >= ms) return rtf.format(-Math.floor(elapsed / ms), unit);
    }
    return 'just now';
}

const MAX_BRANCH_CHARS = 16;

/** The branch for display: "HEAD" when detached, at most 16 characters (ellipsis included). */
export function branchLabel(branch: string | null): string {
    if (branch === null) return 'HEAD';
    return branch.length > MAX_BRANCH_CHARS ? `${branch.slice(0, MAX_BRANCH_CHARS - 1)}…` : branch;
}

/** Git status refresh: every 5 s while there is something to commit, else every 30 s. */
export function gitStatusPollMs(status: { dirty: boolean; hasPending: boolean } | undefined): number {
    return status && (status.dirty || status.hasPending) ? 5_000 : 30_000;
}

export interface HeapUsage {
    percent: number;
    level: 'ok' | 'warning' | 'critical';
}

const CRITICAL_RATIO = 0.9;

/** Heap use against the V8 heap limit; the server decides when it is a warning (>75%). */
export function heapUsage(status: { heapUsedMB?: number; heapLimitMB?: number; heapWarning?: boolean }): HeapUsage | null {
    const { heapUsedMB, heapLimitMB } = status;
    if (heapUsedMB === undefined || !heapLimitMB) return null;
    const ratio = heapUsedMB / heapLimitMB;
    const level = ratio >= CRITICAL_RATIO ? 'critical' : status.heapWarning ? 'warning' : 'ok';
    return { percent: Math.round(ratio * 100), level };
}

/** "240 ms" under a second, else seconds with one decimal ("1.2s"). */
export function formatDuration(ms: number): string {
    return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)}s`;
}
