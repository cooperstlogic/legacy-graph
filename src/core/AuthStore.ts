// src/core/AuthStore.ts — the live /_meta/auth.yaml (SPECIFICATION.md §7.3 Session revocation)
//
// Holds the auth config the server enforces. Changes made through the API go through
// `update`; changes made on disk (the CLI, a hand edit) are picked up by `refresh`, which
// re-reads the file before each use and applies it when its contents changed. An invalid
// file is ignored, and a deleted one never turns auth off while the server runs.
import * as fs from 'fs/promises';
import * as path from 'path';
import { Mutex } from 'async-mutex';
import { loadAuthConfig } from '../api/middleware/auth';
import { dumpYaml, loadYaml } from './yaml';
import { AuthConfigSchema, type AuthConfig, type AuthUser } from '../schemas/AuthSchema';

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

async function readRaw(file: string): Promise<string | null> {
    try {
        return await fs.readFile(file, 'utf-8');
    } catch {
        return null;
    }
}

export class AuthStore {
    private inFlight: Promise<void> | null = null;
    private queued: Promise<void> | null = null;
    private readonly writeLock = new Mutex();
    /** The file on disk failed to load (we keep enforcing the last valid config). */
    private fileInvalid = false;

    private constructor(
        private readonly dataDir: string,
        private current: AuthConfig,
        private raw: string | null,
    ) {}

    /** Load auth.yaml at boot. Null when there is none (auth off). Throws when it is invalid. */
    static async load(dataDir: string): Promise<AuthStore | null> {
        const raw = await readRaw(authFilePath(dataDir));
        const config = await loadAuthConfig(dataDir);
        if (!config) return null;
        return new AuthStore(dataDir, config, raw);
    }

    get config(): AuthConfig {
        return this.current;
    }

    findUser(username: string): AuthUser | undefined {
        return this.current.users.find(u => u.username === username);
    }

    /**
     * Re-read auth.yaml and apply it if its contents changed. Called before every use, so a
     * change applies to the next request. The file is compared by contents, not modification
     * time, which coarse filesystem timestamps can leave unchanged. Concurrent calls share
     * reads, but a call never resolves on a read that started before it.
     */
    refresh(): Promise<void> {
        if (!this.inFlight) {
            this.inFlight = this.reloadIfChanged().finally(() => { this.inFlight = null; });
            return this.inFlight;
        }
        if (!this.queued) {
            this.queued = this.inFlight.then(() => {
                this.queued = null;
                return this.refresh();
            });
        }
        return this.queued;
    }

    private async reloadIfChanged(): Promise<void> {
        const raw = await readRaw(authFilePath(this.dataDir));
        // Deleted: keep enforcing the last config (auth is turned on or off only at boot)
        if (raw === null || raw === this.raw) return;
        try {
            this.current = AuthConfigSchema.parse(loadYaml(raw));
            this.fileInvalid = false;
        } catch (err) {
            console.error(`[Auth] Ignoring invalid ${authFilePath(this.dataDir)}; keeping the last valid config:`,
                err instanceof Error ? err.message : err);
            this.fileInvalid = true;
        }
        this.raw = raw; // an invalid file is logged once, until it changes again
    }

    /**
     * Change the config: serialized, applied to the latest file on disk, written and
     * enforced at once. `change` may throw to abort without writing. Refused with
     * AuthFileInvalidError while the file on disk is invalid, so a hand edit in progress
     * is never overwritten with the last valid config.
     */
    async update<T>(change: (config: AuthConfig) => Promise<{ config: AuthConfig; result: T }>): Promise<T> {
        return this.writeLock.runExclusive(async () => {
            await this.refresh();
            if (this.fileInvalid) throw new AuthFileInvalidError();
            const { config, result } = await change(this.current);
            await writeAuthFile(this.dataDir, config);
            this.current = config;
            this.raw = await readRaw(authFilePath(this.dataDir));
            return result;
        });
    }
}
