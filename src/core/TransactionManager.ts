// src/core/TransactionManager.ts
import { Mutex } from 'async-mutex';
import git from 'isomorphic-git';
import * as nodeFs from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { resolveWithinRoot } from './safePath';
import { currentWriteContext, type OperationHint } from './writeContext';

export type { OperationHint, OperationKind } from './writeContext';

export interface TransactionManagerOptions {
    debounceMs?: number; // Default: 5000 (5 seconds)
    author?: { name: string; email: string };
    onFileWritten?: (absolutePath: string) => void;
    /** Git identity for a username (default: `gitIdentity(username)`). */
    authorIdentity?: (username: string) => GitIdentity;
}

export interface GitIdentity { name: string; email: string }

/**
 * A user's git identity (SPECIFICATION.md §7.1 Commit Author). The name is the username
 * without `<`, `>` or control characters, which git commit headers cannot hold; the email
 * is the configured one, else `<username>@legacygraph.local` with characters other than
 * letters, digits, `.`, `_` and `-` replaced by `-`.
 */
export function gitIdentity(username: string, email?: string): GitIdentity {
    // eslint-disable-next-line no-control-regex -- stripping control characters is the point
    const name = username.replace(/[<>]/g, '').replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim() || 'user';
    const local = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'user';
    return { name, email: email ?? `${local}@legacygraph.local` };
}

interface PendingWrite {
    relativePath: string;
    label: string;
    /** Username, or null for writes with no signed-in user (committed as the server). */
    author: string | null;
    /** The operation that made this write, for a semantic commit message. */
    hint?: OperationHint;
    /** Queued by `removeFile`. */
    removal: boolean;
}

/** Commit messages follow the 72-character git convention. */
const MAX_MESSAGE = 72;

/** An explicit hint, else the one the request in progress set. */
function resolveHint(hint: OperationHint | undefined): OperationHint | undefined {
    return hint ?? currentWriteContext()?.hint;
}

/** Comma-separated detail parts, each once, in first-seen order. */
function mergeDetails(details: Array<string | undefined>): string | undefined {
    const parts = new Set<string>();
    for (const detail of details) {
        for (const part of (detail ?? '').split(',')) {
            const trimmed = part.trim();
            if (trimmed) parts.add(trimmed);
        }
    }
    return parts.size > 0 ? [...parts].join(', ') : undefined;
}

/** The semantic commit message for one operation (SPECIFICATION.md §7.1 Commit Message). */
export function describeOperation(hint: OperationHint): string {
    const { subject, detail, count } = hint;
    let message: string;
    switch (hint.kind) {
        case 'create_person': message = `Add person: ${subject}`; break;
        case 'update_person': message = `Update person: ${subject}${detail ? ` — ${detail}` : ''}`; break;
        case 'delete_person': message = `Delete person: ${subject}`; break;
        case 'upload_media': message = `Upload photo for: ${subject}`; break;
        case 'delete_media': message = `Remove photo from: ${subject}`; break;
        case 'import_gedcom': {
            const n = count ?? 0;
            message = `Import ${n} ${n === 1 ? 'person' : 'people'} from ${subject}`;
            break;
        }
        case 'create_story': message = `Add story: ${subject}`; break;
        case 'update_story': message = `Update story: ${subject}`; break;
        case 'delete_story': message = `Delete story: ${subject}`; break;
        default: message = subject;
    }
    return message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE - 1).trimEnd()}…` : message;
}

/** An explicit author, else the signed-in user of the request in progress. */
function resolveAuthor(author: string | null | undefined): string | null {
    return author !== undefined ? author : currentWriteContext()?.username ?? null;
}

export class TransactionManager {
    private rootDir: string;
    private writeMutex: Mutex;
    private debounceMs: number;
    private debounceTimer: ReturnType<typeof setTimeout> | null = null;
    private pendingWrites: PendingWrite[] = [];
    private commitMutex: Mutex;
    private author: { name: string; email: string };
    private onFileWritten?: (absolutePath: string) => void;
    private authorIdentity: (username: string) => GitIdentity;

    constructor(rootDir: string, options: TransactionManagerOptions = {}) {
        this.rootDir = rootDir;
        this.writeMutex = new Mutex();
        this.commitMutex = new Mutex();
        this.debounceMs = options.debounceMs ?? 5000;
        this.author = options.author ?? { name: 'LegacyGraph', email: 'legacygraph@localhost' };
        this.onFileWritten = options.onFileWritten;
        this.authorIdentity = options.authorIdentity ?? (username => gitIdentity(username));
    }

    /**
     * Write a file to disk immediately and queue it for the next batched git commit.
     * The commit fires after `debounceMs` of inactivity.
     */
    async writeFile(
        relativePath: string, content: string, label: string, author?: string | null, hint?: OperationHint,
    ): Promise<void> {
        const by = resolveAuthor(author);
        const why = resolveHint(hint);
        // Checked absolute path for the file system (throws if it escapes rootDir)
        const targetPath = resolveWithinRoot(this.rootDir, relativePath);
        // Reported to GraphEngine as a self-write; it canonicalizes the path to match
        // the watcher's event paths.
        const selfWriteKey = path.join(this.rootDir, relativePath);
        await this.writeMutex.runExclusive(async () => {
            // Ensure parent directory exists
            await fs.mkdir(path.dirname(targetPath), { recursive: true });

            // Write to file system immediately
            await fs.writeFile(targetPath, content, 'utf8');

            // Notify GraphEngine to register self-write (prevents watcher deduplication)
            if (this.onFileWritten) {
                this.onFileWritten(selfWriteKey);
            }

            // Queue for commit
            this.pendingWrites.push({ relativePath, label, author: by, hint: why, removal: false });

            // Reset debounce timer
            this.resetDebounce();
        });
    }

    /**
     * Stage a file deletion for the next batched git commit.
     * The file must already be removed from disk before calling this.
     */
    async removeFile(relativePath: string, label: string, author?: string | null, hint?: OperationHint): Promise<void> {
        resolveWithinRoot(this.rootDir, relativePath);
        const by = resolveAuthor(author);
        const why = resolveHint(hint);
        await this.writeMutex.runExclusive(async () => {
            this.pendingWrites.push({ relativePath, label, author: by, hint: why, removal: true });
            this.resetDebounce();
        });
    }

    /**
     * Track a file that was already written to disk (e.g., binary uploads).
     * Queues it for git staging in the next batched commit.
     */
    async trackFile(relativePath: string, label: string, author?: string | null, hint?: OperationHint): Promise<void> {
        resolveWithinRoot(this.rootDir, relativePath);
        const by = resolveAuthor(author);
        const why = resolveHint(hint);
        await this.writeMutex.runExclusive(async () => {
            this.pendingWrites.push({ relativePath, label, author: by, hint: why, removal: false });
            this.resetDebounce();
        });
    }

    /**
     * Force an immediate commit of all pending changes, bypassing the debounce window.
     * Safe to call even when nothing is pending (no-op). A non-blank `messageOverride`
     * replaces the generated message of every commit this flush makes.
     */
    async flush(messageOverride?: string): Promise<void> {
        this.clearDebounce();
        await this.commitPending(messageOverride);
    }

    /**
     * Commit everything pending, then run `fn` while no write can be queued and no commit
     * can run (writes made meanwhile wait until `fn` finishes). For operations that change
     * the working tree wholesale, such as a full-repo restore.
     */
    async withRepoLock<T>(fn: () => Promise<T>): Promise<T> {
        this.clearDebounce();
        return this.commitMutex.runExclusive(async () => {
            // A write can be queued while the commit runs (it holds only the commit lock):
            // commit again until nothing is pending under the write lock.
            for (let attempt = 0; attempt < 5; attempt++) {
                await this.commitPendingLocked();
                const outcome = await this.writeMutex.runExclusive(async () =>
                    this.pendingWrites.length > 0 ? null : { value: await fn() });
                if (outcome) return outcome.value;
            }
            throw new Error('Could not commit pending changes');
        });
    }

    /**
     * Human-readable labels of the queued writes, one per path (its latest label), in the
     * order the paths were first queued. A path whose latest write is a removal reads
     * `"<label> (deleted)"`.
     */
    getPendingLabels(): string[] {
        const latest = new Map<string, PendingWrite>();
        for (const write of this.pendingWrites) latest.set(write.relativePath, write);
        const labels = new Set<string>();
        for (const write of latest.values()) labels.add(write.removal ? `${write.label} (deleted)` : write.label);
        return [...labels];
    }

    /**
     * Stamp the current author's queued writes with one hint (e.g. a GEDCOM import's N
     * person files become one "Import N people from …" commit). Writes queued afterwards,
     * and other authors' writes, keep their own hints.
     */
    setBatchHint(hint: OperationHint): void {
        const author = resolveAuthor(undefined);
        for (const write of this.pendingWrites) {
            if (write.author === author) write.hint = hint;
        }
    }

    /** The git identity commits by `username` get (the server's for null). */
    async identityFor(username: string | null): Promise<GitIdentity> {
        return username === null ? this.serverIdentity() : this.authorIdentity(username);
    }

    /**
     * Clean up timers. Call on graceful shutdown.
     */
    async destroy(): Promise<void> {
        this.clearDebounce();
        await this.commitPending();
    }

    /**
     * Returns true if there are pending writes waiting to be committed.
     */
    hasPending(): boolean {
        return this.pendingWrites.length > 0;
    }

    private resetDebounce(): void {
        this.clearDebounce();
        this.debounceTimer = setTimeout(() => {
            this.commitPending().catch(err => {
                console.error('[TransactionManager] Debounced commit failed:', err);
            });
        }, this.debounceMs);
    }

    private clearDebounce(): void {
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer);
            this.debounceTimer = null;
        }
    }

    /**
     * Commit all pending writes, one git commit per author (SPECIFICATION.md §7.1).
     * Not atomic across authors: each author's commit stands alone, and if one fails
     * the others still land and only the failed author's writes are re-queued.
     * Uses isomorphic-git (pure JS, in-process — no child-process spawning).
     * Protected by a mutex to prevent concurrent commit operations.
     */
    private async commitPending(messageOverride?: string): Promise<void> {
        await this.commitMutex.runExclusive(() => this.commitPendingLocked(messageOverride));
    }

    /** `commitPending` for a caller that holds the commit lock. */
    private async commitPendingLocked(messageOverride?: string): Promise<void> {
        const override = messageOverride?.trim() || undefined;
        {
            // Drain the queue and snapshot each path's content in one step, under the write
            // lock: a write made after this belongs to the next batch, so a later edit by
            // another user cannot end up in (and be credited to) this batch's commits.
            const drained = await this.writeMutex.runExclusive(async () => {
                const batch = this.pendingWrites;
                this.pendingWrites = [];
                try {
                    return { batch, snapshot: await this.snapshot(batch) };
                } catch (err: unknown) {
                    console.error('[TransactionManager] Commit failed:', err instanceof Error ? err.message : String(err));
                    this.pendingWrites.unshift(...batch);
                    return null;
                }
            });
            if (!drained || drained.batch.length === 0) return;
            const { batch, snapshot } = drained;

            // A path can be queued several times per batch (write, then delete, then write
            // again), so stage each path once from its final state rather than replaying the
            // queue. Replaying would `git.add` a file that no longer exists, fail the whole
            // batch, and re-queue it forever. A path belongs to its last writer.
            const latestByPath = new Map<string, PendingWrite>();
            for (const write of batch) {
                const previous = latestByPath.get(write.relativePath);
                latestByPath.delete(write.relativePath);
                // Repeated updates to one subject: the commit names every detail they changed
                const merged = previous?.hint && write.hint && previous.author === write.author
                    && previous.hint.kind === write.hint.kind && previous.hint.subject === write.hint.subject
                    ? { ...write, hint: { ...write.hint, detail: mergeDetails([previous.hint.detail, write.hint.detail]) } }
                    : write;
                latestByPath.set(write.relativePath, merged);
            }

            // One commit per author, in the order each author first wrote in the batch.
            const groups = new Map<string | null, PendingWrite[]>();
            for (const write of batch) {
                if (!groups.has(write.author)) groups.set(write.author, []);
            }
            for (const write of latestByPath.values()) groups.get(write.author)!.push(write);

            const serverIdentity = await this.serverIdentity();
            const failed: PendingWrite[] = [];
            for (const [author, writes] of groups) {
                if (writes.length === 0) continue;
                const paths = new Set(writes.map(w => w.relativePath));
                try {
                    const identity = author === null ? serverIdentity : this.authorIdentity(author);
                    await this.commitGroup(writes, snapshot, identity, serverIdentity, override);
                } catch (err: unknown) {
                    console.error('[TransactionManager] Commit failed:', err instanceof Error ? err.message : String(err));
                    // Unstage this group so its changes cannot ride along in another commit
                    await this.unstage([...paths]);
                    failed.push(...batch.filter(w => paths.has(w.relativePath)));
                }
            }
            // Re-queue failed writes ahead of any made since, so a newer write to the same
            // path stays its last writer.
            if (failed.length > 0) this.pendingWrites.unshift(...failed);
        }
    }

    /** Each path's content now: the blob oid it is stored as, or null if the file is gone. */
    private async snapshot(batch: PendingWrite[]): Promise<Map<string, string | null>> {
        const snapshot = new Map<string, string | null>();
        for (const { relativePath } of batch) {
            if (snapshot.has(relativePath)) continue;
            let blob: Buffer | null;
            try {
                blob = await fs.readFile(path.join(this.rootDir, relativePath));
            } catch (err: unknown) {
                if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
                blob = null;
            }
            snapshot.set(relativePath, blob
                ? await git.writeBlob({ fs: nodeFs, dir: this.rootDir, blob: new Uint8Array(blob) })
                : null);
        }
        return snapshot;
    }

    /** Stage one author's paths from the batch snapshot and commit them, if anything changed. */
    private async commitGroup(
        writes: PendingWrite[], snapshot: Map<string, string | null>, author: GitIdentity, committer: GitIdentity,
        messageOverride?: string,
    ): Promise<void> {
        const filepaths = writes.map(w => w.relativePath);
        // Paths staged as removals: the commit message describes what was staged
        const removed = new Set<string>();
        for (const filepath of filepaths) {
            const oid = snapshot.get(filepath);
            if (oid) {
                await git.updateIndex({ fs: nodeFs, dir: this.rootDir, filepath, oid, add: true });
            } else {
                // No-op for a path that was never tracked
                await git.remove({ fs: nodeFs, dir: this.rootDir, filepath });
                removed.add(filepath);
            }
        }

        // Skip the commit if the group nets out to no change (e.g. a new file
        // created and deleted inside the debounce window)
        const matrix = await git.statusMatrix({ fs: nodeFs, dir: this.rootDir, filepaths });
        const changed = new Set(matrix.filter(([, head, , stage]) => head !== stage).map(([filepath]) => filepath));
        const committed = writes.filter(w => changed.has(w.relativePath));
        if (committed.length === 0) return;

        await git.commit({
            fs: nodeFs,
            dir: this.rootDir,
            message: messageOverride ?? this.buildCommitMessage(committed, removed),
            author,
            committer,
        });
    }

    /** Reset paths in the index to HEAD (best effort). */
    private async unstage(filepaths: string[]): Promise<void> {
        for (const filepath of filepaths) {
            try {
                await git.resetIndex({ fs: nodeFs, dir: this.rootDir, filepath });
            } catch (err: unknown) {
                console.error('[TransactionManager] Unstage failed:', err instanceof Error ? err.message : String(err));
            }
        }
    }

    /** The server's git identity: git config user.name/user.email, else the configured default. */
    private async serverIdentity(): Promise<GitIdentity> {
        try {
            const name = await git.getConfig({ fs: nodeFs, dir: this.rootDir, path: 'user.name' });
            const email = await git.getConfig({ fs: nodeFs, dir: this.rootDir, path: 'user.email' });
            if (name && email) return { name, email };
        } catch {
            // Use the default if config is not available
        }
        return this.author;
    }

    /**
     * Build a commit message from the batch of writes.
     * Format: "Update N files: Label1, Label2 (deleted), ... and M more", or
     * "Delete N files: …" when every file in the batch was removed.
     * Respects the 72-char git convention by breaking at word (label) boundaries
     * and appending a count of omitted labels rather than cutting mid-word.
     */
    private buildCommitMessage(batch: PendingWrite[], removed: Set<string>): string {
        // One operation (every write carries the same kind and subject): its semantic message
        const first = batch[0]?.hint;
        if (first && batch.every(w => w.hint && w.hint.kind === first.kind && w.hint.subject === first.subject)) {
            return describeOperation({ ...first, detail: mergeDetails(batch.map(w => w.hint!.detail)) });
        }

        const fileWord = batch.length === 1 ? 'file' : 'files';
        const allRemoved = batch.every(w => removed.has(w.relativePath));
        const prefix = `${allRemoved ? 'Delete' : 'Update'} ${batch.length} ${fileWord}: `;

        const labels = batch.map(w => !allRemoved && removed.has(w.relativePath) ? `${w.label} (deleted)` : w.label);
        const included: string[] = [];

        for (let i = 0; i < labels.length; i++) {
            const remaining = labels.length - i;
            const candidate = prefix + [...included, labels[i]].join(', ');

            // Check whether adding this label (plus a potential suffix for the rest) fits
            const wouldFit = (candidate + (remaining - 1 > 0 ? `, and ${remaining - 1} more` : '')).length <= 72;
            if (wouldFit) {
                included.push(labels[i]);
            } else {
                // No room — append "and N more" and stop
                const omitted = labels.length - included.length;
                return prefix + included.join(', ') + (included.length > 0 ? `, and ${omitted} more` : `and ${omitted} more`);
            }
        }

        return prefix + included.join(', ');
    }

    // Legacy method for backward compatibility
    async writePerson(filename: string, content: string, reason: string): Promise<void> {
        await this.writeFile(filename, content, reason);
        await this.flush();
    }
}
