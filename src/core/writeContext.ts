// src/core/writeContext.ts — who is writing, and why (SPECIFICATION.md §7.1 Commit Author / Commit Message)
//
// Every API request runs inside a context (opened by the server before the auth guard,
// which fills in the username). TransactionManager reads it to attribute queued writes,
// so code that writes on a route's behalf needs no author parameter. A route can also set
// the operation it performs (`setOperationHint`): every write it then queues carries that
// hint, which gives the commit a semantic message.
import { AsyncLocalStorage } from 'async_hooks';

export type OperationKind = 'create_person' | 'update_person' | 'delete_person'
    | 'upload_media' | 'delete_media' | 'import_gedcom'
    | 'create_story' | 'update_story' | 'delete_story' | 'generic';

export interface OperationHint {
    kind: OperationKind;
    /** Who or what the operation is about: a person's name, a story title, a file name. */
    subject: string;
    /** What changed (comma-separated field names for `update_person`). */
    detail?: string;
    /** How many items (people imported for `import_gedcom`). */
    count?: number;
}

export interface WriteContext {
    /** Signed-in user, or null when auth is off. */
    username: string | null;
    /** The operation the request performs, for commit messages. */
    hint?: OperationHint;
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

/** Record the operation the current request performs (no-op outside a write context). */
export function setOperationHint(hint: OperationHint): void {
    const context = storage.getStore();
    if (context) context.hint = hint;
}
