// tests/core/dataDir.test.ts
//
// prepareDataDir(): a self-hosted server pointed at an empty folder sets it up itself
// (SPECIFICATION.md §7.4 "Data folder"), so the watcher, /assets/ and git commits work
// from the first boot.
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import gitLib from 'isomorphic-git';
import { prepareDataDir } from '../../src/core/dataDir';

describe('prepareDataDir', () => {
    const dirs: string[] = [];
    const tempDir = () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'data-dir-test-'));
        dirs.push(dir);
        return dir;
    };

    afterEach(() => {
        for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('creates the data folder layout', async () => {
        const dir = tempDir();

        await prepareDataDir(dir);

        for (const sub of ['people', 'stories', 'assets', '_meta']) {
            expect(fs.statSync(path.join(dir, sub)).isDirectory()).toBe(true);
        }
    });

    it('creates the data folder itself when it does not exist', async () => {
        const dir = path.join(tempDir(), 'family-tree');

        await prepareDataDir(dir);

        expect(fs.statSync(path.join(dir, 'people')).isDirectory()).toBe(true);
    });

    it('starts a git repository on branch main', async () => {
        const dir = tempDir();

        const result = await prepareDataDir(dir);

        expect(result.createdRepo).toBe(true);
        expect(await gitLib.currentBranch({ fs, dir })).toBe('main');
    });

    it('leaves an existing repository and its files alone', async () => {
        const dir = tempDir();
        await gitLib.init({ fs, dir, defaultBranch: 'trunk' });
        fs.mkdirSync(path.join(dir, 'people'));
        fs.writeFileSync(path.join(dir, 'people', 'N_a.yaml'), 'id: N_a\n');

        const result = await prepareDataDir(dir);

        expect(result.createdRepo).toBe(false);
        expect(await gitLib.currentBranch({ fs, dir })).toBe('trunk');
        expect(fs.readFileSync(path.join(dir, 'people', 'N_a.yaml'), 'utf-8')).toBe('id: N_a\n');
    });

    it('does not start a repository when told not to', async () => {
        const dir = tempDir();

        const result = await prepareDataDir(dir, { initRepo: false });

        expect(result.createdRepo).toBe(false);
        expect(fs.existsSync(path.join(dir, '.git'))).toBe(false);
        expect(fs.existsSync(path.join(dir, 'people'))).toBe(true);
    });
});
