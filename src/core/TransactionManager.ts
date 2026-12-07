// src/core/TransactionManager.ts
import { Mutex } from 'async-mutex';
import git from 'isomorphic-git';
import * as nodeFs from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { resolveWithinRoot } from './safePath';
import { currentWriteContext } from './writeContext';

export interface TransactionManagerOptions {
    debounceMs?: number; // Default: 5000 (5 seconds)
    author?: { name: string; email: string };
    onFileWritten?: (absolutePath: string) => void;
    /** Git identity for a username (default: `<username> <username@legacygraph.local>`). */
    authorIdentity?: (username: string) => GitIdentity;
}

export interface GitIdentity { name: string; email: string }

interface PendingWrite {
    relativePath: string;
    label: string;
    /** Username, or null for writes with no signed-in user (committed as the server). */
    author: string | null;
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
        this.authorIdentity = options.authorIdentity
            ?? (username => ({ name: username, email: `${username}@legacygraph.local` }));
    }

    /**
     * Write a file to disk immediately and queue it for the next batched git commit.
     * The commit fires after `debounceMs` of inactivity.
     */
    async writeFile(relativePath: string, content: string, label: string, author?: string | null): Promise<void> {
        const by = resolveAuthor(author);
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
            this.pendingWrites.push({ relativePath, label, author: by });

            // Reset debounce timer
            this.resetDebounce();
        });
    }

    /**
     * Stage a file deletion for the next batched git commit.
     * The file must already be removed from disk before calling this.
     */
    async removeFile(relativePath: string, label: string, author?: string | null): Promise<void> {
        resolveWithinRoot(this.rootDir, relativePath);
        const by = resolveAuthor(author);
        await this.writeMutex.runExclusive(async () => {
            this.pendingWrites.push({ relativePath, label, author: by });
            this.resetDebounce();
        });
    }

    /**
     * Track a file that was already written to disk (e.g., binary uploads).
     * Queues it for git staging in the next batched commit.
     */
    async trackFile(relativePath: string, label: string, author?: string | null): Promise<void> {
        resolveWithinRoot(this.rootDir, relativePath);
        const by = resolveAuthor(author);
        await this.writeMutex.runExclusive(async () => {
            this.pendingWrites.push({ relativePath, label, author: by });
            this.resetDebounce();
        });
    }

    /**
     * Force an immediate commit of all pending changes, bypassing the debounce window.
     * Safe to call even when nothing is pending (no-op).
     */
    async flush(): Promise<void> {
        this.clearDebounce();
        await this.commitPending();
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
     * Commit all pending writes in a single atomic git commit.
     * Uses isomorphic-git (pure JS, in-process — no child-process spawning).
     * Protected by a mutex to prevent concurrent commit operations.
     */
    private async commitPending(): Promise<void> {
        await this.commitMutex.runExclusive(async () => {
            if (this.pendingWrites.length === 0) return;

            // Drain pending writes
            const batch = [...this.pendingWrites];
            this.pendingWrites = [];

            // A path can be queued several times per batch (write, then delete, then write
            // again), so stage each path once from its final state on disk rather than
            // replaying the queue. Replaying would `git.add` a file that no longer exists,
            // fail the whole batch, and re-queue it forever. A path belongs to its last writer.
            const latestByPath = new Map<string, PendingWrite>();
            for (const write of batch) {
                latestByPath.delete(write.relativePath);
                latestByPath.set(write.relativePath, write);
            }

            // One commit per author, in the order each author first wrote in the batch.
            const groups = new Map<string | null, PendingWrite[]>();
            for (const write of batch) {
                if (!groups.has(write.author)) groups.set(write.author, []);
            }
            for (const write of latestByPath.values()) groups.get(write.author)!.push(write);

            const serverIdentity = await this.serverIdentity();
            const committedPaths = new Set<string>();
            try {
                for (const [author, writes] of groups) {
                    if (writes.length === 0) continue;
                    await this.commitGroup(writes, author === null ? serverIdentity : this.authorIdentity(author), serverIdentity);
                    for (const w of writes) committedPaths.add(w.relativePath);
                }
            } catch (err: unknown) {
                console.error('[TransactionManager] Commit failed:', err instanceof Error ? err.message : String(err));
                // Re-queue the writes not yet committed so they're not lost
                this.pendingWrites.push(...batch.filter(w => !committedPaths.has(w.relativePath)));
            }
        });
    }

    /** Stage one author's paths from their state on disk and commit them, if anything changed. */
    private async commitGroup(writes: PendingWrite[], author: GitIdentity, committer: GitIdentity): Promise<void> {
        const filepaths = writes.map(w => w.relativePath);
        for (const filepath of filepaths) {
            if (nodeFs.existsSync(path.join(this.rootDir, filepath))) {
                await git.add({ fs: nodeFs, dir: this.rootDir, filepath });
            } else {
                // No-op for a path that was never tracked
                await git.remove({ fs: nodeFs, dir: this.rootDir, filepath });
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
            // Truncated at 72 chars per git convention
            message: this.buildCommitMessage(committed),
            author,
            committer,
        });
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
     * Format: "Update N files: Label1, Label2, ... and M more"
     * Respects the 72-char git convention by breaking at word (label) boundaries
     * and appending a count of omitted labels rather than cutting mid-word.
     */
    private buildCommitMessage(batch: PendingWrite[]): string {
        const fileWord = batch.length === 1 ? 'file' : 'files';
        const prefix = `Update ${batch.length} ${fileWord}: `;

        const labels = batch.map(w => w.label);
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
