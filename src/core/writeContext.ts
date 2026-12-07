// src/core/writeContext.ts — who is writing (SPECIFICATION.md §7.1 Commit Author)
//
// Every API request runs inside a context (opened by the server before the auth guard,
// which fills in the username). TransactionManager reads it to attribute queued writes,
// so code that writes on a route's behalf needs no author parameter.
import { AsyncLocalStorage } from 'async_hooks';

export interface WriteContext {
    /** Signed-in user, or null when auth is off. */
    username: string | null;
}

const storage = new AsyncLocalStorage<WriteContext>();

/** Run `fn` with the given write context. */
export function runWithWriteContext<T>(context: WriteContext, fn: () => T): T {
    return storage.run(context, fn);
}

/** The current write context, if any (API requests have one; the watcher and scripts don't). */
export function currentWriteContext(): WriteContext | undefined {
    return storage.getStore();
}
