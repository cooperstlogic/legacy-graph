// tests/core/TransactionManager.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as nodeFs from 'fs';
import * as path from 'path';
import git from 'isomorphic-git';
import { TransactionManager, gitIdentity } from '../../src/core/TransactionManager';
import { runWithWriteContext } from '../../src/core/writeContext';

const REPO_DIR = path.join(__dirname, 'temp_repo');

describe('TransactionManager', () => {
    let txManager: TransactionManager;

    beforeEach(async () => {
        // Initialize a real git repo using isomorphic-git
        if (fs.existsSync(REPO_DIR)) fs.rmSync(REPO_DIR, { recursive: true, force: true });
        fs.mkdirSync(REPO_DIR, { recursive: true });
        await git.init({ fs: nodeFs, dir: REPO_DIR });
        await git.setConfig({ fs: nodeFs, dir: REPO_DIR, path: 'user.name', value: 'Tester' });
        await git.setConfig({ fs: nodeFs, dir: REPO_DIR, path: 'user.email', value: 'test@test.com' });

        txManager = new TransactionManager(REPO_DIR, { debounceMs: 200 }); // Short debounce for tests
    });

    afterEach(async () => {
        await txManager.destroy();
        fs.rmSync(REPO_DIR, { recursive: true, force: true });
    });

    it('should write file to disk immediately', async () => {
        await txManager.writeFile('people/test.yaml', 'name: Test', 'Test Person');

        const content = fs.readFileSync(path.join(REPO_DIR, 'people/test.yaml'), 'utf8');
        expect(content).toBe('name: Test');
    });

    it('should batch rapid writes into a single git commit', async () => {
        // Write 3 files in rapid succession
        await txManager.writeFile('people/a.yaml', 'name: A', 'Person A');
        await txManager.writeFile('people/b.yaml', 'name: B', 'Person B');
        await txManager.writeFile('people/c.yaml', 'name: C', 'Person C');

        // All 3 files should exist on disk immediately
        expect(fs.existsSync(path.join(REPO_DIR, 'people/a.yaml'))).toBe(true);
        expect(fs.existsSync(path.join(REPO_DIR, 'people/b.yaml'))).toBe(true);
        expect(fs.existsSync(path.join(REPO_DIR, 'people/c.yaml'))).toBe(true);

        // Flush to commit all pending writes (tests batching without timer flakiness)
        await txManager.flush();

        // Verify exactly ONE commit was created (not 3 separate ones) via isomorphic-git
        const log = await git.log({ fs: nodeFs, dir: REPO_DIR });
        expect(log.length).toBe(1);
        expect(log[0].commit.message).toContain('Update 3 files');
    });

    it('should flush pending changes immediately on demand', async () => {
        await txManager.writeFile('people/flush.yaml', 'name: Flush', 'Flush Test');

        // Flush immediately — don't wait for debounce
        await txManager.flush();

        const log = await git.log({ fs: nodeFs, dir: REPO_DIR });
        expect(log.length).toBe(1);
        expect(log[0].commit.message).toContain('Update 1 file');
    });

    it('should not create empty commits when no pending changes', async () => {
        await txManager.flush(); // Nothing pending

        try {
            const log = await git.log({ fs: nodeFs, dir: REPO_DIR });
            expect(log.length).toBe(0);
        } catch {
            // No commits at all — expected for an empty repo (isomorphic-git throws NotFoundError)
        }
    });

    it('should include file labels in commit message', async () => {
        await txManager.writeFile('people/john.yaml', 'name: John', 'John Doe');
        await txManager.writeFile('people/jane.yaml', 'name: Jane', 'Jane Doe');
        await txManager.flush();

        const log = await git.log({ fs: nodeFs, dir: REPO_DIR });
        expect(log[0].commit.message).toContain('John Doe');
        expect(log[0].commit.message).toContain('Jane Doe');
    });

    it('should truncate commit messages at 72 chars', async () => {
        // Write many files to create a very long commit message
        for (let i = 0; i < 20; i++) {
            await txManager.writeFile(`people/p${i}.yaml`, `name: Person${i}`, `Person ${i}`);
        }
        await txManager.flush();

        const log = await git.log({ fs: nodeFs, dir: REPO_DIR });
        // First line of commit message should be ≤72 chars
        const firstLine = log[0].commit.message.split('\n')[0];
        expect(firstLine.length).toBeLessThanOrEqual(72);
    });

    it('should handle sequential batches correctly', async () => {
        // First batch
        await txManager.writeFile('people/first.yaml', 'name: First', 'First');
        await txManager.flush();

        // Second batch
        await txManager.writeFile('people/second.yaml', 'name: Second', 'Second');
        await txManager.flush();

        const log = await git.log({ fs: nodeFs, dir: REPO_DIR });
        expect(log.length).toBe(2);
    });

    it('should use isomorphic-git for in-process git operations (no child-process spawning)', () => {
        // Migration verification: TransactionManager must use isomorphic-git (pure JS, in-process)
        // instead of simple-git (which spawns child processes for every git command).
        const sourcePath = path.resolve(__dirname, '../../src/core/TransactionManager.ts');
        const source = fs.readFileSync(sourcePath, 'utf8');
        expect(source).not.toContain("from 'simple-git'");
        expect(source).toContain('isomorphic-git');
    });

    describe('batches where a file changes state more than once', () => {
        const headFiles = async () => {
            const oid = await git.resolveRef({ fs: nodeFs, dir: REPO_DIR, ref: 'HEAD' });
            return git.listFiles({ fs: nodeFs, dir: REPO_DIR, ref: oid });
        };
        const commitCount = async () => {
            try {
                return (await git.log({ fs: nodeFs, dir: REPO_DIR })).length;
            } catch {
                return 0; // No commits yet
            }
        };

        it('commits the rest of a batch when a new file is written then deleted before the commit', async () => {
            await txManager.writeFile('people/gone.yaml', 'name: Gone', 'Gone');
            fs.rmSync(path.join(REPO_DIR, 'people/gone.yaml'));
            await txManager.removeFile('people/gone.yaml', 'Gone');
            await txManager.writeFile('people/kept.yaml', 'name: Kept', 'Kept');

            await txManager.flush();

            expect(txManager.hasPending()).toBe(false);
            expect(await headFiles()).toEqual(['people/kept.yaml']);
        });

        // Deletes people/racing.yaml as the commit snapshots the batch: after the file
        // before it was read, before racing.yaml is (requests delete files outside the lock).
        const deleteRacingMidSnapshot = () => {
            const realWriteBlob = git.writeBlob.bind(git);
            let done = false;
            return vi.spyOn(git, 'writeBlob').mockImplementation(async (args) => {
                if (!done) {
                    done = true;
                    fs.rmSync(path.join(REPO_DIR, 'people/racing.yaml'));
                }
                return realWriteBlob(args);
            });
        };

        it('commits the batch when a file is deleted while the commit is snapshotting it', async () => {
            await txManager.writeFile('people/kept.yaml', 'name: Kept', 'Kept');
            await txManager.writeFile('people/racing.yaml', 'name: Racing', 'Racing');
            const spy = deleteRacingMidSnapshot();
            try {
                await txManager.flush();
            } finally {
                spy.mockRestore();
            }

            expect(txManager.hasPending()).toBe(false);
            expect(await headFiles()).toEqual(['people/kept.yaml']);
        });

        it('describes a file deleted while the commit is snapshotting it as a deletion', async () => {
            await txManager.writeFile('people/racing.yaml', 'name: Racing', 'Racing');
            await txManager.flush();

            await txManager.writeFile('people/kept.yaml', 'name: Kept', 'Kept');
            await txManager.writeFile('people/racing.yaml', 'name: Racing v2', 'Racing');
            const spy = deleteRacingMidSnapshot();
            try {
                await txManager.flush();
            } finally {
                spy.mockRestore();
            }

            const [latest] = await git.log({ fs: nodeFs, dir: REPO_DIR, depth: 1 });
            expect(latest.commit.message).toContain('Racing (deleted)');
            expect(latest.commit.message).toContain('Kept');
            expect(latest.commit.message).not.toContain('Kept (deleted)');
        });

        it('describes a batch of deletions as deletions', async () => {
            await txManager.writeFile('people/old.yaml', 'name: Old', 'Old');
            await txManager.flush();

            fs.rmSync(path.join(REPO_DIR, 'people/old.yaml'));
            await txManager.removeFile('people/old.yaml', 'Old');
            await txManager.flush();

            const [latest] = await git.log({ fs: nodeFs, dir: REPO_DIR, depth: 1 });
            expect(latest.commit.message.trim()).toBe('Delete 1 file: Old');
        });

        it('keeps committing later batches after a write-then-delete batch', async () => {
            // An uploaded asset deleted before its commit: tracked, then removed from disk
            fs.mkdirSync(path.join(REPO_DIR, 'assets'), { recursive: true });
            fs.writeFileSync(path.join(REPO_DIR, 'assets/photo.jpg'), 'jpg');
            await txManager.trackFile('assets/photo.jpg', 'asset photo.jpg');
            fs.rmSync(path.join(REPO_DIR, 'assets/photo.jpg'));
            await txManager.removeFile('assets/photo.jpg', 'asset photo.jpg');
            await txManager.flush();

            await txManager.writeFile('people/later.yaml', 'name: Later', 'Later');
            await txManager.flush();

            expect(txManager.hasPending()).toBe(false);
            expect(await commitCount()).toBe(1);
            expect(await headFiles()).toEqual(['people/later.yaml']);
        });

        it('commits a file written then deleted without a removeFile call as absent', async () => {
            await txManager.writeFile('people/base.yaml', 'name: Base', 'Base');
            await txManager.writeFile('people/vanished.yaml', 'name: Vanished', 'Vanished');
            fs.rmSync(path.join(REPO_DIR, 'people/vanished.yaml'));

            await txManager.flush();

            expect(txManager.hasPending()).toBe(false);
            expect(await headFiles()).toEqual(['people/base.yaml']);
        });

        it('removes a committed file that is rewritten then deleted within one batch', async () => {
            await txManager.writeFile('people/keep.yaml', 'name: Keep', 'Keep');
            await txManager.writeFile('people/old.yaml', 'name: Old', 'Old');
            await txManager.flush();

            await txManager.writeFile('people/old.yaml', 'name: Old v2', 'Old');
            fs.rmSync(path.join(REPO_DIR, 'people/old.yaml'));
            await txManager.removeFile('people/old.yaml', 'Old');
            await txManager.flush();

            expect(txManager.hasPending()).toBe(false);
            expect(await commitCount()).toBe(2);
            expect(await headFiles()).toEqual(['people/keep.yaml']);
        });

        it('commits the final content of a file deleted then recreated within one batch', async () => {
            await txManager.writeFile('people/back.yaml', 'name: Back', 'Back');
            await txManager.flush();

            fs.rmSync(path.join(REPO_DIR, 'people/back.yaml'));
            await txManager.removeFile('people/back.yaml', 'Back');
            await txManager.writeFile('people/back.yaml', 'name: Back again', 'Back');
            await txManager.flush();

            const oid = await git.resolveRef({ fs: nodeFs, dir: REPO_DIR, ref: 'HEAD' });
            const { blob } = await git.readBlob({ fs: nodeFs, dir: REPO_DIR, oid, filepath: 'people/back.yaml' });
            expect(Buffer.from(blob).toString('utf8')).toBe('name: Back again');
        });

        it('does not create an empty commit when a batch nets out to no change', async () => {
            await txManager.writeFile('people/base.yaml', 'name: Base', 'Base');
            await txManager.flush();

            await txManager.writeFile('people/temp.yaml', 'name: Temp', 'Temp');
            fs.rmSync(path.join(REPO_DIR, 'people/temp.yaml'));
            await txManager.removeFile('people/temp.yaml', 'Temp');
            await txManager.flush();

            expect(txManager.hasPending()).toBe(false);
            expect(await commitCount()).toBe(1);
        });
    });

    describe('reporting its own writes to the file watcher', () => {
        // The watcher can see a file being created before fs.writeFile resolves (inotify
        // reports the create while the file is still empty). If the write is reported only
        // afterwards, the watcher takes the empty file for a hand-made one and gives it an
        // ID and a new name (seen in CI as N_unknown-unknown-*.yaml).
        it('reports the path before the file is created or changed', async () => {
            const seen: Array<{ reported: string; onDisk: string | null }> = [];
            const reporting = new TransactionManager(REPO_DIR, {
                debounceMs: 600_000,
                onFileWritten: reported => {
                    const file = path.join(REPO_DIR, 'people/new.yaml');
                    seen.push({ reported, onDisk: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null });
                },
            });
            try {
                await reporting.writeFile('people/new.yaml', 'name: First', 'First');
                await reporting.writeFile('people/new.yaml', 'name: Second', 'Second');
            } finally {
                await reporting.destroy();
            }
            const reported = path.join(REPO_DIR, 'people/new.yaml');
            expect(seen).toEqual([
                { reported, onDisk: null },
                { reported, onDisk: 'name: First' },
            ]);
        });

        it('reports nothing for a write refused before it starts', async () => {
            const reported: string[] = [];
            const reporting = new TransactionManager(REPO_DIR, { debounceMs: 600_000, onFileWritten: p => reported.push(p) });
            try {
                await expect(reporting.writeFile('../tx-escape.txt', 'x', 'escape')).rejects.toThrow(/outside/);
            } finally {
                await reporting.destroy();
            }
            expect(reported).toEqual([]);
        });
    });

    describe('paths outside the root', () => {
        const outside = path.join(REPO_DIR, '..', 'tx-escape.txt');

        afterEach(() => {
            fs.rmSync(outside, { force: true });
        });

        it('writeFile rejects a path that escapes the root and writes nothing', async () => {
            await expect(txManager.writeFile('../tx-escape.txt', 'x', 'escape')).rejects.toThrow(/outside/);
            expect(fs.existsSync(outside)).toBe(false);
        });

        it('writeFile rejects an absolute path', async () => {
            await expect(txManager.writeFile(outside, 'x', 'escape')).rejects.toThrow(/outside/);
            expect(fs.existsSync(outside)).toBe(false);
        });

        it('trackFile and removeFile reject paths that escape the root', async () => {
            await expect(txManager.trackFile('../tx-escape.txt', 'escape')).rejects.toThrow(/outside/);
            await expect(txManager.removeFile('people/../../tx-escape.txt', 'escape')).rejects.toThrow(/outside/);
        });
    });
});

describe('TransactionManager commit authors', () => {
    const DIR = path.join(__dirname, 'temp_repo_authors');
    let tx: TransactionManager;

    beforeEach(async () => {
        if (fs.existsSync(DIR)) fs.rmSync(DIR, { recursive: true, force: true });
        fs.mkdirSync(DIR, { recursive: true });
        await git.init({ fs: nodeFs, dir: DIR });
        await git.setConfig({ fs: nodeFs, dir: DIR, path: 'user.name', value: 'Server' });
        await git.setConfig({ fs: nodeFs, dir: DIR, path: 'user.email', value: 'server@test' });
        tx = new TransactionManager(DIR, {
            debounceMs: 60_000,
            authorIdentity: (username) => username === 'alice'
                ? { name: 'alice', email: 'alice@example.com' }
                : { name: username, email: `${username}@legacygraph.local` },
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await tx.destroy();
        fs.rmSync(DIR, { recursive: true, force: true });
    });

    const realCommit = git.commit;
    /** Make git.commit fail for commits authored by `name` (all of them, or only the first). */
    const failCommitsBy = (name: string, opts: { once?: boolean; during?: () => Promise<void> } = {}) => {
        let failed = false;
        return vi.spyOn(git, 'commit').mockImplementation(async (args) => {
            if (args.author?.name === name && !(opts.once && failed)) {
                const first = !failed;
                failed = true;
                if (first && opts.during) await opts.during();
                throw new Error(`commit failed for ${name}`);
            }
            return realCommit(args);
        });
    };
    const contentAt = async (oid: string, filepath: string) =>
        Buffer.from((await git.readBlob({ fs: nodeFs, dir: DIR, oid, filepath })).blob).toString('utf8');

    const log = async () => (await git.log({ fs: nodeFs, dir: DIR })).reverse();
    const filesIn = async (oid: string, parent?: string) => {
        const files: string[] = [];
        await git.walk({
            fs: nodeFs, dir: DIR,
            trees: [git.TREE({ ref: oid }), ...(parent ? [git.TREE({ ref: parent })] : [])],
            map: async (filepath, entries) => {
                if (filepath === '.') return;
                const [a, b] = entries!;
                if ((await a?.type()) === 'tree') return;
                if (!parent || (await a?.oid()) !== (await b?.oid())) files.push(filepath);
            },
        });
        return files.sort();
    };

    it('commits each author’s writes separately, as that author', async () => {
        await tx.writeFile('people/a.yaml', 'a', 'Person A', 'alice');
        await tx.writeFile('people/b.yaml', 'b', 'Person B', 'bob');
        await tx.writeFile('people/c.yaml', 'c', 'Person C', 'alice');
        await tx.flush();

        const commits = await log();
        expect(commits).toHaveLength(2);
        expect(commits[0].commit.author).toMatchObject({ name: 'alice', email: 'alice@example.com' });
        expect(commits[0].commit.committer).toMatchObject({ name: 'Server', email: 'server@test' });
        expect(commits[0].commit.message.trim()).toBe('Update 2 files: Person A, Person C');
        expect(await filesIn(commits[0].oid)).toEqual(['people/a.yaml', 'people/c.yaml']);
        expect(commits[1].commit.author).toMatchObject({ name: 'bob', email: 'bob@legacygraph.local' });
        expect(await filesIn(commits[1].oid, commits[0].oid)).toEqual(['people/b.yaml']);
    });

    it('attributes a path written by two authors to the last writer, once', async () => {
        await tx.writeFile('people/a.yaml', 'v1', 'Person A', 'alice');
        await tx.writeFile('people/a.yaml', 'v2', 'Person A', 'bob');
        await tx.flush();

        const commits = await log();
        expect(commits).toHaveLength(1);
        expect(commits[0].commit.author.name).toBe('bob');
    });

    it('uses the server identity for writes with no author', async () => {
        await tx.writeFile('people/a.yaml', 'a', 'Person A');
        await tx.flush();
        const [commit] = await log();
        expect(commit.commit.author).toMatchObject({ name: 'Server', email: 'server@test' });
    });

    it('takes the author from the request context when none is passed', async () => {
        await runWithWriteContext({ username: 'carol' }, () => tx.writeFile('people/a.yaml', 'a', 'Person A'));
        await tx.flush();
        const [commit] = await log();
        expect(commit.commit.author.name).toBe('carol');
    });

    it('commits a file as it was when the batch was taken, not as a later writer left it', async () => {
        await tx.writeFile('people/c.yaml', 'c', 'Person C', 'carol');
        await tx.writeFile('people/x.yaml', 'v1', 'Person X', 'alice');
        // Bob saves x.yaml while carol's commit (the first group) is being made
        let wrote = false;
        vi.spyOn(git, 'commit').mockImplementation(async (args) => {
            if (!wrote) {
                wrote = true;
                await tx.writeFile('people/x.yaml', 'v2', 'Person X', 'bob');
            }
            return realCommit(args);
        });
        await tx.flush();
        await tx.flush();

        const commits = await log();
        expect(commits.map(c => c.commit.author.name)).toEqual(['carol', 'alice', 'bob']);
        expect(await contentAt(commits[1].oid, 'people/x.yaml')).toBe('v1');
        expect(await contentAt(commits[2].oid, 'people/x.yaml')).toBe('v2');
    });

    it('does not let a failed author’s staged files ride along in the next author’s commit', async () => {
        // Bob's commit keeps failing; carol saves while the first attempt is failing,
        // so on the next flush her write comes first in the queue.
        failCommitsBy('bob', { during: () => tx.writeFile('people/c.yaml', 'c', 'Person C', 'carol') });
        await tx.writeFile('people/b.yaml', 'b', 'Person B', 'bob');
        await tx.flush();
        await tx.flush();

        const commits = await log();
        expect(commits.map(c => c.commit.author.name)).toEqual(['carol']);
        expect(await filesIn(commits[0].oid)).toEqual(['people/c.yaml']);
        expect(tx.hasPending()).toBe(true);

        vi.restoreAllMocks();
        await tx.flush();
        const after = await log();
        expect(after.map(c => c.commit.author.name)).toEqual(['carol', 'bob']);
        expect(await filesIn(after[1].oid, after[0].oid)).toEqual(['people/b.yaml']);
    });

    it('commits the other authors when one author’s commit fails, and re-queues only that author', async () => {
        failCommitsBy('bob');
        await tx.writeFile('people/a.yaml', 'a', 'Person A', 'alice');
        await tx.writeFile('people/b.yaml', 'b', 'Person B', 'bob');
        await tx.writeFile('people/c.yaml', 'c', 'Person C', 'carol');
        await tx.flush();

        const commits = await log();
        expect(commits.map(c => c.commit.author.name)).toEqual(['alice', 'carol']);
        expect(await filesIn(commits[1].oid, commits[0].oid)).toEqual(['people/c.yaml']);
        expect(tx.hasPending()).toBe(true);

        vi.restoreAllMocks();
        await tx.flush();
        const after = await log();
        expect(after.map(c => c.commit.author.name)).toEqual(['alice', 'carol', 'bob']);
        expect(await filesIn(after[2].oid, after[1].oid)).toEqual(['people/b.yaml']);
    });

    it('keeps a newer write as the last writer when an older failed write is re-queued', async () => {
        await tx.writeFile('people/x.yaml', 'v1', 'Person X', 'bob');
        // Carol saves x.yaml while bob's commit is failing
        vi.spyOn(git, 'commit').mockImplementationOnce(async () => {
            await tx.writeFile('people/x.yaml', 'v2', 'Person X', 'carol');
            throw new Error('commit failed');
        });
        await tx.flush();
        await tx.flush();

        const commits = await log();
        expect(commits.map(c => c.commit.author.name)).toEqual(['carol']);
        expect(await contentAt(commits[0].oid, 'people/x.yaml')).toBe('v2');
    });

    it('commits a user whose name has characters git headers cannot hold', async () => {
        const plain = new TransactionManager(DIR, { debounceMs: 60_000 });
        await plain.writeFile('people/a.yaml', 'a', 'Person A', 'ann <x>\nEvil: y');
        await plain.flush();
        const [commit] = await log();
        expect(commit.commit.author.name).toBe('ann x Evil: y');
        expect(commit.commit.author.email).toBe('ann-x-Evil-y@legacygraph.local');
        await plain.destroy();
    });
});

describe('gitIdentity', () => {
    it('uses the username and a default email', () => {
        expect(gitIdentity('bob')).toEqual({ name: 'bob', email: 'bob@legacygraph.local' });
    });

    it('uses the configured email when given', () => {
        expect(gitIdentity('alice', 'alice@example.com')).toEqual({ name: 'alice', email: 'alice@example.com' });
    });

    it('drops angle brackets and control characters, and never returns an empty name', () => {
        expect(gitIdentity('a<b>\tc')).toEqual({ name: 'ab c', email: 'ab-c@legacygraph.local' });
        expect(gitIdentity('<>')).toEqual({ name: 'user', email: 'user@legacygraph.local' });
    });
});
