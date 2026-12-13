// src/core/dataDir.ts — set up a new data folder at startup (SPECIFICATION.md §7.4)
//
// A self-hosted install points DATA_DIR (or the Docker bind mount) at an empty folder.
// Without this, the people watcher cannot start (it watches people/, which nothing has
// created yet), /assets/ has no root, and every commit fails because there is no repository.
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import git from 'isomorphic-git';
import { isGitRepo } from './GitHistory';

/** Folders the server reads or watches from the first boot. */
export const DATA_DIR_LAYOUT = ['people', 'stories', 'assets', '_meta'] as const;

export interface PrepareDataDirResult {
    /** A git repository was started in the data folder. */
    createdRepo: boolean;
}

/**
 * Create the data folder's layout and, unless `initRepo` is false, a git repository on
 * `main` when `<dataDir>/.git` is missing. Existing folders, files and repositories are left
 * alone. Failures (such as a read-only folder) are logged, not thrown: the server still starts.
 */
export async function prepareDataDir(dataDir: string, options: { initRepo?: boolean } = {}): Promise<PrepareDataDirResult> {
    try {
        for (const sub of DATA_DIR_LAYOUT) {
            await fsp.mkdir(path.join(dataDir, sub), { recursive: true });
        }
    } catch (err) {
        console.warn(`[DataDir] Could not create the data folder layout in ${dataDir}:`, err instanceof Error ? err.message : err);
    }

    if (options.initRepo === false || await isGitRepo(dataDir)) return { createdRepo: false };
    try {
        await git.init({ fs, dir: dataDir, defaultBranch: 'main' });
        console.log(`[DataDir] Started a git repository in ${dataDir} (branch main): every edit is committed to it.`);
        return { createdRepo: true };
    } catch (err) {
        console.warn(`[DataDir] Could not start a git repository in ${dataDir}; edits will not be committed:`, err instanceof Error ? err.message : err);
        return { createdRepo: false };
    }
}
