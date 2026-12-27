// Read-only git history views (SPECIFICATION.md §7.2): object caching and ref resolution.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import git from 'isomorphic-git';
import { commitDetail, fileHistory, gitStatus, isValidTagName, listCommits, resolveCommit } from '../../src/core/GitHistory';

describe('GitHistory', () => {
    let dir: string;
    const author = { name: 'Tester', email: 'test@test.com' };

    const commitFile = async (file: string, content: string, message: string) => {
        fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
        fs.writeFileSync(path.join(dir, file), content);
        await git.add({ fs, dir, filepath: file });
        return git.commit({ fs, dir, message, author });
    };

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-history-core-'));
        await git.init({ fs, dir });
        await commitFile('people/a.yaml', 'a1', 'Add a');
        await commitFile('people/b.yaml', 'b1', 'Add b');
        await commitFile('people/a.yaml', 'a2', 'Change a');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    describe('object cache', () => {
        it('passes an object cache to every isomorphic-git read', async () => {
            const spies = (['readTree', 'readCommit', 'readBlob', 'readObject', 'readTag', 'walk', 'log'] as const)
                .map(name => vi.spyOn(git, name));
            await fileHistory(dir, 'people/a.yaml', 20, 0);
            await listCommits(dir, 20, 0);
            const head = await git.resolveRef({ fs, dir, ref: 'HEAD' });
            await commitDetail(dir, head);
            const calls = spies.flatMap(spy => spy.mock.calls);
            expect(calls.length).toBeGreaterThan(0);
            for (const [args] of calls) expect((args as { cache?: unknown }).cache).toEqual(expect.any(Object));
        });

        it('reads a file’s history once per HEAD', async () => {
            const first = await fileHistory(dir, 'people/a.yaml', 20, 0);
            expect(first.commits.map(c => c.message)).toEqual(['Change a', 'Add a']);
            const readTree = vi.spyOn(git, 'readTree');
            const again = await fileHistory(dir, 'people/a.yaml', 20, 0);
            expect(again).toEqual(first);
            expect(readTree).not.toHaveBeenCalled();

            // A new commit moves HEAD: the history is read again
            await commitFile('people/a.yaml', 'a3', 'Change a again');
            const moved = await fileHistory(dir, 'people/a.yaml', 20, 0);
            expect(moved.commits.map(c => c.message)).toEqual(['Change a again', 'Change a', 'Add a']);
        });
    });

    describe('resolveCommit / commitDetail', () => {
        it('does not treat an annotated tag object id as a commit hash', async () => {
            const head = await git.resolveRef({ fs, dir, ref: 'HEAD' });
            await git.annotatedTag({ fs, dir, ref: 'snap', message: 'Snap', tagger: author });
            const tagOid = await git.resolveRef({ fs, dir, ref: 'refs/tags/snap' });
            expect(tagOid).not.toBe(head);

            expect(await commitDetail(dir, tagOid)).toBeNull();
            expect(await resolveCommit(dir, tagOid, true)).toBeNull();
            // The tag's name still resolves (peeled to its commit)
            expect(await resolveCommit(dir, 'snap', true)).toBe(head);
        });
    });

    describe('isValidTagName', () => {
        it('accepts ordinary snapshot names', () => {
            for (const name of ['snap-one', 'before-1850-cleanup', 'release/2024', 'v1.2', 'Ünïcode']) {
                expect(isValidTagName(name), name).toBe(true);
            }
        });

        it('rejects names git would refuse or that leave refs/tags', () => {
            for (const name of [
                '', '..', '../heads/master', '../../../people/x.yaml', 'a/../b', '/abs', 'trailing/', 'a//b',
                '.hidden', 'a/.b', 'x.lock', 'a.', 'has space', 'tab\there', 'new\nline', 'a~1', 'a^', 'a:b',
                'a?', 'a*', 'a[', 'back\\slash', 'a@{1}', '@', 'del\x7f',
            ]) {
                expect(isValidTagName(name), JSON.stringify(name)).toBe(false);
            }
        });
    });

    describe('gitStatus dirty', () => {
        it('is clean when only the server\'s own _meta cache files are untracked or changed', async () => {
            fs.mkdirSync(path.join(dir, '_meta'), { recursive: true });
            for (const f of ['.graph-cache.json', '.search-index.json', '.geocode-cache.json', '.batch-geocode-results.json']) {
                fs.writeFileSync(path.join(dir, '_meta', f), '{}');
            }
            expect((await gitStatus(dir)).dirty).toBe(false);
        });

        it('is clean when a cache file was committed by hand and has changed since', async () => {
            await commitFile('_meta/.graph-cache.json', '{}', 'Commit a cache by mistake');
            fs.writeFileSync(path.join(dir, '_meta', '.graph-cache.json'), '{"changed":true}');
            expect((await gitStatus(dir)).dirty).toBe(false);
        });

        it('is clean when only macOS .DS_Store files are untracked, at any depth', async () => {
            fs.writeFileSync(path.join(dir, '.DS_Store'), 'x');
            fs.writeFileSync(path.join(dir, 'people', '.DS_Store'), 'x');
            expect((await gitStatus(dir)).dirty).toBe(false);
        });

        it('is clean when a .DS_Store was committed by hand and has changed since', async () => {
            await commitFile('people/.DS_Store', 'x', 'Commit a .DS_Store by mistake');
            fs.writeFileSync(path.join(dir, 'people', '.DS_Store'), 'changed');
            expect((await gitStatus(dir)).dirty).toBe(false);
        });

        it('is dirty for a file that only ends in .DS_Store', async () => {
            fs.writeFileSync(path.join(dir, 'people', 'x.DS_Store'), 'x');
            expect((await gitStatus(dir)).dirty).toBe(true);
        });

        it('is dirty for a changed or new data file, including other _meta files', async () => {
            fs.writeFileSync(path.join(dir, 'people', 'a.yaml'), 'a3');
            expect((await gitStatus(dir)).dirty).toBe(true);
            fs.writeFileSync(path.join(dir, 'people', 'a.yaml'), 'a2');
            expect((await gitStatus(dir)).dirty).toBe(false);
            fs.mkdirSync(path.join(dir, '_meta'), { recursive: true });
            fs.writeFileSync(path.join(dir, '_meta', 'assets.yaml'), 'x: 1');
            expect((await gitStatus(dir)).dirty).toBe(true);
        });
    });
});
