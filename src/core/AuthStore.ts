// src/core/AuthStore.ts — the live /_meta/auth.yaml (SPECIFICATION.md §7.3 Session revocation)
//
// Holds the auth config the server enforces. Changes made through the API go through
// `save`; changes made on disk (the CLI, a hand edit) are picked up by `refresh`, which
// re-reads the file when its modification time changed. An invalid file is ignored, and
// a deleted one never turns auth off while the server runs.
import * as fs from 'fs/promises';
import * as path from 'path';
import { Mutex } from 'async-mutex';
import { loadAuthConfig } from '../api/middleware/auth';
import { dumpYaml } from './yaml';
import type { AuthConfig, AuthUser } from '../schemas/AuthSchema';

export function authFilePath(dataDir: string): string {
    return path.join(dataDir, '_meta', 'auth.yaml');
}

/** Write auth.yaml atomically, readable by its owner only. Never through git. */
export async function writeAuthFile(dataDir: string, config: AuthConfig): Promise<void> {
    const authPath = authFilePath(dataDir);
    await fs.mkdir(path.dirname(authPath), { recursive: true });
    const tmpPath = `${authPath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, dumpYaml(config), { mode: 0o600 });
    await fs.rename(tmpPath, authPath);
    await fs.chmod(authPath, 0o600);
}

/** auth.yaml on disk is invalid: a change through the API would overwrite it. */
export class AuthFileInvalidError extends Error {
    constructor() {
        super('auth.yaml on the server is not valid. Fix or restore the file, then try again.');
        this.name = 'AuthFileInvalidError';
    }
}

async function mtimeOf(file: string): Promise<number | null> {
    try {
        return (await fs.stat(file)).mtimeMs;
    } catch {
        return null;
    }
}

export class AuthStore {
    private lastCheck = 0;
    private refreshing: Promise<void> | null = null;
    private readonly writeLock = new Mutex();
    /** The file on disk failed to load (we keep enforcing the last valid config). */
    private fileInvalid = false;

    private constructor(
        private readonly dataDir: string,
        private current: AuthConfig,
        private mtimeMs: number | null,
        private readonly reloadIntervalMs: number,
    ) {}

    /** Load auth.yaml at boot. Null when there is none (auth off). Throws when it is invalid. */
    static async load(dataDir: string, options: { reloadIntervalMs?: number } = {}): Promise<AuthStore | null> {
        const mtime = await mtimeOf(authFilePath(dataDir));
        const config = await loadAuthConfig(dataDir);
        if (!config) return null;
        return new AuthStore(dataDir, config, mtime, options.reloadIntervalMs ?? 1000);
    }

    get config(): AuthConfig {
        return this.current;
    }

    findUser(username: string): AuthUser | undefined {
        return this.current.users.find(u => u.username === username);
    }

    /** Re-read auth.yaml if it changed on disk (checked at most once per reload interval). */
    async refresh(): Promise<void> {
        if (this.refreshing) return this.refreshing;
        const now = Date.now();
        if (now - this.lastCheck < this.reloadIntervalMs) return;
        this.lastCheck = now;
        this.refreshing = this.reloadIfChanged().finally(() => { this.refreshing = null; });
        return this.refreshing;
    }

    private async reloadIfChanged(): Promise<void> {
        const mtime = await mtimeOf(authFilePath(this.dataDir));
        // Deleted: keep enforcing the last config (auth is turned on or off only at boot)
        if (mtime === null || mtime === this.mtimeMs) return;
        try {
            const config = await loadAuthConfig(this.dataDir);
            if (config) {
                this.current = config;
                this.mtimeMs = mtime;
                this.fileInvalid = false;
            }
        } catch (err) {
            console.error(`[Auth] Ignoring invalid ${authFilePath(this.dataDir)}; keeping the last valid config:`,
                err instanceof Error ? err.message : err);
            this.mtimeMs = mtime; // don't log again until it changes
            this.fileInvalid = true;
        }
    }

    /**
     * Change the config: serialized, applied to the latest file on disk, written and
     * enforced at once. `change` may throw to abort without writing. Refused with
     * AuthFileInvalidError while the file on disk is invalid, so a hand edit in progress
     * is never overwritten with the last valid config.
     */
    async update<T>(change: (config: AuthConfig) => Promise<{ config: AuthConfig; result: T }>): Promise<T> {
        return this.writeLock.runExclusive(async () => {
            this.lastCheck = 0;
            await this.refresh();
            if (this.fileInvalid) throw new AuthFileInvalidError();
            const { config, result } = await change(this.current);
            await this.save(config);
            return result;
        });
    }

    /** Write a new config (atomically, 0600) and enforce it at once. */
    async save(config: AuthConfig): Promise<void> {
        await writeAuthFile(this.dataDir, config);
        this.current = config;
        this.fileInvalid = false;
        this.mtimeMs = await mtimeOf(authFilePath(this.dataDir));
    }
}
