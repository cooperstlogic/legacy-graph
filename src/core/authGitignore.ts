// src/core/authGitignore.ts — keep _meta/auth.yaml out of git, in git (SPECIFICATION.md §7.3)
//
// `auth:add-user` adds `_meta/auth.yaml` to the data folder's .gitignore but cannot commit
// it: it may run while the server does, and only the server commits (TransactionManager).
// So at startup the server makes sure the line is there whenever auth.yaml exists, and
// commits .gitignore when the committed copy lacks it. Backups then carry it, and a folder
// restored from one ignores the password hashes. The commit is HEAD's .gitignore plus that
// line, so uncommitted hand edits to .gitignore stay uncommitted. Ignoring does not untrack:
// an auth.yaml already in git stays there, so the server warns about it (it never removes it).
import * as fs from 'fs/promises';
import * as nodeFs from 'fs';
import * as path from 'path';
import git from 'isomorphic-git';
import { authFilePath } from './AuthStore';
import { ensureGitignored, ignoresAuthFile, withAuthFileIgnored } from './authUsers';
import type { TransactionManager } from './TransactionManager';

const AUTH_FILE = '_meta/auth.yaml';

export const AUTH_GITIGNORE_COMMIT = 'Ignore _meta/auth.yaml (logins)';

async function exists(file: string): Promise<boolean> {
    try {
        await fs.access(file);
        return true;
    } catch {
        return false;
    }
}

/** .gitignore as committed at HEAD, or null (no repository, no commit, or no such file). */
async function committedGitignore(dataDir: string): Promise<string | null> {
    try {
        const oid = await git.resolveRef({ fs: nodeFs, dir: dataDir, ref: 'HEAD' });
        const { blob } = await git.readBlob({ fs: nodeFs, dir: dataDir, oid, filepath: '.gitignore' });
        return Buffer.from(blob).toString('utf-8');
    } catch {
        return null;
    }
}

/** Whether `_meta/auth.yaml` is in the git index (tracked): ignoring it does not untrack it. */
async function authFileTracked(dataDir: string): Promise<boolean> {
    try {
        return (await git.listFiles({ fs: nodeFs, dir: dataDir })).includes(AUTH_FILE);
    } catch {
        return false;
    }
}

/**
 * When auth.yaml exists: add its line to .gitignore if missing, and if HEAD's .gitignore
 * does not ignore it, commit HEAD's .gitignore plus that line now (as the server; a
 * .gitignore HEAD does not track is committed as it is on disk). Warns when auth.yaml is
 * tracked in git. Returns whether it committed. Outside a git repository it only fixes
 * the file. Call it outside `withRepoLock` (it takes the commit lock itself).
 */
export async function commitAuthGitignore(dataDir: string, txManager: TransactionManager): Promise<boolean> {
    if (!await exists(authFilePath(dataDir))) return false;
    await ensureGitignored(dataDir);
    if (!await exists(path.join(dataDir, '.git'))) return false;
    if (await authFileTracked(dataDir)) {
        console.warn(`[Server] ${AUTH_FILE} (password hashes) is tracked in the data folder's git repository, `
            + `so it is in its history and backups even though .gitignore lists it. To stop tracking it `
            + `(the file stays), run in the data folder: git rm --cached ${AUTH_FILE} && git commit -m "Stop tracking ${AUTH_FILE}"`);
    }
    const committed = await committedGitignore(dataDir);
    if (committed !== null && ignoresAuthFile(committed)) return false;
    const content = committed !== null
        ? withAuthFileIgnored(committed)
        : await fs.readFile(path.join(dataDir, '.gitignore'), 'utf-8');
    await txManager.commitContent('.gitignore', content, AUTH_GITIGNORE_COMMIT);
    return true;
}
