// Optimistic concurrency on the client (SPECIFICATION.md §5.5).
//
// Every person and story file has a version (`_version`, `ETag`). Saves send `If-Match`
// with the version the user edited from, and the server answers 409 CONFLICT when someone
// else changed the file since. This module:
//   - serializes this tab's writes per entity, so a save never races our own upload;
//   - resolves the base version when the request starts (not when it was queued);
//   - reports every write's previous and new version, so editors can follow their own writes
//     without also following other people's.
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { ApiError, throwApiError } from './errors';

export type EntityKind = 'person' | 'story';

export interface WriteEvent {
    kind: EntityKind;
    id: string;
    /** Version the write replaced (null for a new file). */
    previous: string | null;
    /** Version after the write. */
    version: string;
}

/** A base version, or a getter read when the request starts. */
export type BaseVersion = string | null | undefined | (() => string | null | undefined);

const entityKey = (kind: EntityKind, id: string) => `${kind}:${id}`;

// ── Write events ─────────────────────────────────────────────────────────────

const listeners = new Set<(event: WriteEvent) => void>();

/** Subscribe to this tab's writes. Returns an unsubscribe function. */
export function onWrite(listener: (event: WriteEvent) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

function noteWrite(event: WriteEvent): void {
    for (const listener of [...listeners]) listener(event);
}

/** Report a write made without versionedFetch (e.g. a create, whose id comes from the response). */
export function noteWriteFromResponse(kind: EntityKind, id: string, response: Response): void {
    const version = parseVersionHeader(response.headers.get('ETag'));
    if (version) {
        noteWrite({ kind, id, previous: parseVersionHeader(response.headers.get('X-Previous-Version')), version });
    }
}

/**
 * Where an editor's base version goes after a write in this tab: forward to the new version
 * when the write replaced the base (it was built on what the editor had), else unchanged
 * (something else changed the file first, so the editor's next save must conflict).
 * A `*` base (Overwrite when the version was unknown) moves to whatever this tab wrote.
 */
export function advanceBase(base: string | null, event: WriteEvent): string | null {
    // `*` is a one-shot Overwrite: after it, follow the version it wrote
    return event.previous === base || base === '*' ? event.version : base;
}

/**
 * A base version for one save. It is read when the request starts, which can be after other
 * writes to the same entity, and after its editor is gone: it follows them until `stop()`.
 */
export function followWrites(kind: EntityKind, id: string, base: string | null): { get: () => string | null; stop: () => void } {
    let current = base;
    const stop = onWrite((event) => {
        if (event.kind === kind && event.id === id) current = advanceBase(current, event);
    });
    return { get: () => current, stop };
}

// ── Requests ─────────────────────────────────────────────────────────────────

/** A version from an `ETag` / `X-Previous-Version` header, without quotes or `W/`. */
export function parseVersionHeader(value: string | null): string | null {
    if (!value) return null;
    return value.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1') || null;
}

const queues = new Map<string, Promise<unknown>>();

/** Run `fn` after every earlier write queued under `key` has settled. */
export function serializeWrites<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = queues.get(key) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    const settled = run.catch(() => undefined);
    queues.set(key, settled);
    void settled.then(() => { if (queues.get(key) === settled) queues.delete(key); });
    return run;
}

/**
 * Fetch that writes a person or story file: serialized per entity, with `If-Match` when a
 * base version is given, reporting the write on success. Throws ApiError on failure.
 */
export function versionedFetch(
    kind: EntityKind,
    id: string,
    input: string,
    init: RequestInit = {},
    options: { ifMatch?: BaseVersion; fetchImpl?: typeof fetch } = {},
): Promise<Response> {
    return serializeWrites(entityKey(kind, id), async () => {
        const base = typeof options.ifMatch === 'function' ? options.ifMatch() : options.ifMatch;
        const headers = new Headers(init.headers);
        if (base) headers.set('If-Match', `"${base}"`);
        const response = await (options.fetchImpl ?? fetch)(input, { ...init, headers });
        if (!response.ok) await throwApiError(response);
        noteWriteFromResponse(kind, id, response);
        return response;
    });
}

// ── Conflicts ────────────────────────────────────────────────────────────────

export interface ConflictBody<T = unknown> {
    error?: string;
    code?: 'CONFLICT';
    /** The entity as it is now, with its `_version` (missing when the file does not parse). */
    current?: T;
    /** The file's current version; null when it cannot be read. */
    current_version?: string | null;
    modified_by: string | null;
    modified_at: string | null;
}

/** The 409 CONFLICT body of an error, or null for any other error. */
export function conflictOf<T = unknown>(error: unknown): ConflictBody<T> | null {
    if (error instanceof ApiError && error.status === 409 && error.code === 'CONFLICT') {
        return error.body as ConflictBody<T>;
    }
    return null;
}

/**
 * The version an Overwrite should send: the file's current version, or `*` (any version) when
 * the server could not give one, so Overwrite never conflicts again on its own stale base.
 */
export function overwriteVersion(conflict: ConflictBody<{ _version?: string }>): string {
    return conflict.current_version ?? conflict.current?._version ?? '*';
}

/**
 * On a 409 CONFLICT with `current`, put it in the cache under `queryKey` so the page shows
 * the other person's version (§5.5). Returns whether it did.
 */
export function cacheConflictCurrent(
    queryClient: Pick<QueryClient, 'setQueryData'>,
    queryKey: QueryKey,
    error: unknown,
): boolean {
    const current = conflictOf(error)?.current;
    if (!current) return false;
    queryClient.setQueryData(queryKey, current);
    return true;
}

function relativeTime(iso: string, now: Date): string | null {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return null;
    const seconds = Math.max(0, Math.round((now.getTime() - then) / 1000));
    if (seconds < 45) return 'just now';
    const units: Array<[number, string]> = [[86400, 'day'], [3600, 'hour'], [60, 'minute']];
    for (const [size, name] of units) {
        const n = Math.round(seconds / size);
        if (seconds >= size * 0.75 && n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
    }
    return 'just now';
}

/** "bob changed it 3 minutes ago", for conflict messages. */
export function describeConflict(
    conflict: Pick<ConflictBody, 'modified_by' | 'modified_at'>,
    options: { me?: string | null; now?: Date } = {},
): string {
    const when = conflict.modified_at ? relativeTime(conflict.modified_at, options.now ?? new Date()) : null;
    const who = conflict.modified_by === null
        ? 'Someone else (or a change outside the app) changed it'
        : options.me && conflict.modified_by === options.me
            ? 'You changed it in another tab or window'
            : `${conflict.modified_by} changed it`;
    return when ? `${who} ${when}` : who;
}
