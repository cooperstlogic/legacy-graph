// src/core/authGitignore.ts — keep _meta/auth.yaml out of git, in git (SPECIFICATION.md §7.3)
//
// `auth:add-user` adds `_meta/auth.yaml` to the data folder's .gitignore but cannot commit
// it: it may run while the server does, and only the server commits (TransactionManager).
// So at startup the server makes sure the line is there whenever auth.yaml exists, and
// commits .gitignore when the committed copy lacks it. Backups then carry it, and a folder
// restored from one ignores the password hashes.
import * as fs from 'fs/promises';
import * as nodeFs from 'fs';
import * as path from 'path';
import git from 'isomorphic-git';
import { authFilePath } from './AuthStore';
import { ensureGitignored, ignoresAuthFile } from './authUsers';
import type { TransactionManager } from './TransactionManager';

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

/**
 * When auth.yaml exists: add its line to .gitignore if missing, and if HEAD's .gitignore
 * does not ignore it, commit .gitignore now (as the server). Returns whether it committed.
 * Outside a git repository it only fixes the file.
 */
export async function commitAuthGitignore(dataDir: string, txManager: TransactionManager): Promise<boolean> {
    if (!await exists(authFilePath(dataDir))) return false;
    await ensureGitignored(dataDir);
    if (!await exists(path.join(dataDir, '.git'))) return false;
    const committed = await committedGitignore(dataDir);
    if (committed !== null && ignoresAuthFile(committed)) return false;
    await txManager.trackFile('.gitignore', '.gitignore', null, { kind: 'generic', subject: AUTH_GITIGNORE_COMMIT });
    await txManager.flush();
    return true;
}
