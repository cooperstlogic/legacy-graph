// src/core/EditCoordinator.ts — optimistic concurrency for person and story files (SPECIFICATION.md §5.5)
import { createHash } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Mutex } from 'async-mutex';

/**
 * Version of a person or story file: a hash of its bytes on disk. Derived from the file,
 * never from the in-memory graph, so a watcher re-read never changes it.
 */
export function contentVersion(content: string | Buffer): string {
    return createHash('sha256').update(content).digest('hex').slice(0, 20);
}

/**
 * Read a file under `rootDir` (the data directory) and its version, or null when it cannot
 * be read or `filePath` resolves outside `rootDir`. Both paths are absolute or relative to
 * the working directory, as `path.join(dataDir, ...)` builds them.
 */
export async function readVersioned(
    rootDir: string,
    filePath: string,
): Promise<{ content: string; version: string } | null> {
    // Resolve-then-startsWith: the containment check CodeQL recognizes as a path sanitizer
    const base = path.resolve(rootDir);
    const target = path.resolve(filePath);
    if (!target.startsWith(base + path.sep)) return null;
    try {
        const content = await fs.readFile(target, 'utf8');
        return { content, version: contentVersion(content) };
    } catch {
        return null;
    }
}

/**
 * Does an `If-Match` header allow a write to a file whose version is `current`?
 * No header → yes (last write wins). `W/` prefixes and quotes are ignored, a comma-separated
 * list matches if any entry matches, and `*` matches any existing file. `current` is null
 * when the file exists but cannot be read: then only `*` matches.
 */
export function ifMatchSatisfied(header: string | string[] | undefined, current: string | null): boolean {
    if (header === undefined) return true;
    const raw = Array.isArray(header) ? header.join(',') : header;
    const tokens = raw.split(',')
        .map(t => t.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1'))
        .filter(t => t.length > 0);
    if (tokens.length === 0) return true;
    return tokens.some(t => t === '*' || (current !== null && t === current));
}

export const quoteVersion = (version: string) => `"${version}"`;

interface LastWrite {
    version: string;
    username: string | null;
}

/**
 * Serializes writes per file and remembers who made the last API write to each file,
 * so a 409 can say who changed it.
 */
export class EditCoordinator {
    private locks = new Map<string, { mutex: Mutex; users: number }>();
    private lastWrites = new Map<string, LastWrite>();

    /** Run `fn` while holding the lock for `key` (a data-relative file path). */
    async runExclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
        let entry = this.locks.get(key);
        if (!entry) {
            entry = { mutex: new Mutex(), users: 0 };
            this.locks.set(key, entry);
        }
        entry.users++;
        try {
            return await entry.mutex.runExclusive(fn);
        } finally {
            entry.users--;
            if (entry.users === 0) this.locks.delete(key);
        }
    }

    recordWrite(key: string, version: string, username: string | null): void {
        this.lastWrites.set(key, { version, username });
    }

    /**
     * Who made the file's current version, if it was an API write by a signed-in user
     * since this server started. Null when it was changed some other way.
     */
    modifiedBy(key: string, currentVersion: string): string | null {
        const last = this.lastWrites.get(key);
        return last && last.version === currentVersion ? last.username : null;
    }
}
