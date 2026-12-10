// Semantic commit messages, pending labels, batch hints and message overrides
// (SPECIFICATION.md §7.1 Commit Message / Extended Public API).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import git from 'isomorphic-git';
import { TransactionManager, type OperationHint } from '../../src/core/TransactionManager';
import { runWithWriteContext, setOperationHint } from '../../src/core/writeContext';

describe('TransactionManager semantic commits', () => {
    let dir: string;
    let tx: TransactionManager;

    const messages = async () => (await git.log({ fs, dir })).map(c => c.commit.message.trim());
    const lastMessage = async () => (await messages())[0];

    beforeEach(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tx-hints-'));
        await git.init({ fs, dir });
        await git.setConfig({ fs, dir, path: 'user.name', value: 'Tester' });
        await git.setConfig({ fs, dir, path: 'user.email', value: 'test@test.com' });
        tx = new TransactionManager(dir, { debounceMs: 60_000 });
    });

    afterEach(async () => {
        await tx.destroy();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    const write = (file: string, hint?: OperationHint, label = file) =>
        tx.writeFile(file, `content of ${file} ${Math.random()}`, label, undefined, hint);

    it('describes each operation kind', async () => {
        const cases: Array<[OperationHint, string]> = [
            [{ kind: 'create_person', subject: 'Johann Sebastian Bach (1685)' }, 'Add person: Johann Sebastian Bach (1685)'],
            [{ kind: 'update_person', subject: 'Anna Bach', detail: 'events, relationships' }, 'Update person: Anna Bach — events, relationships'],
            [{ kind: 'update_person', subject: 'Anna Bach' }, 'Update person: Anna Bach'],
            [{ kind: 'delete_person', subject: 'Anna Bach' }, 'Delete person: Anna Bach'],
            [{ kind: 'upload_media', subject: 'Johann Bach' }, 'Upload photo for: Johann Bach'],
            [{ kind: 'delete_media', subject: 'Johann Bach' }, 'Remove photo from: Johann Bach'],
            [{ kind: 'import_gedcom', subject: 'Bach-Family.ged', count: 47 }, 'Import 47 people from Bach-Family.ged'],
            [{ kind: 'import_gedcom', subject: 'One.ged', count: 1 }, 'Import 1 person from One.ged'],
            [{ kind: 'create_story', subject: 'The Voyage' }, 'Add story: The Voyage'],
            [{ kind: 'update_story', subject: 'The Voyage' }, 'Update story: The Voyage'],
            [{ kind: 'delete_story', subject: 'The Voyage' }, 'Delete story: The Voyage'],
            [{ kind: 'generic', subject: 'Tidy places' }, 'Tidy places'],
        ];
        for (const [i, [hint, expected]] of cases.entries()) {
            await write(`f${i}.txt`, hint);
            await tx.flush();
            expect(await lastMessage()).toBe(expected);
        }
    });

    it('uses one message for several files written by one operation', async () => {
        const hint: OperationHint = { kind: 'upload_media', subject: 'Johann Bach' };
        await tx.trackFile('assets/x.jpg', 'asset x.jpg', undefined, hint);
        fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'assets/x.jpg'), 'jpg');
        await write('_meta/assets.yaml', hint, 'asset index');
        await write('people/jb.yaml', hint, 'Johann Bach');
        await tx.flush();
        expect(await messages()).toEqual(['Upload photo for: Johann Bach']);
    });

    it('merges the details of several updates to one person', async () => {
        await write('people/a.yaml', { kind: 'update_person', subject: 'Anna Bach', detail: 'events' });
        await write('people/a.yaml', { kind: 'update_person', subject: 'Anna Bach', detail: 'relationships, events' });
        await tx.flush();
        expect(await lastMessage()).toBe('Update person: Anna Bach — events, relationships');
    });

    it('falls back to the file list when operations differ', async () => {
        await write('people/a.yaml', { kind: 'update_person', subject: 'Anna Bach' }, 'Anna Bach');
        await write('people/b.yaml', { kind: 'update_person', subject: 'Carl Bach' }, 'Carl Bach');
        await tx.flush();
        expect(await lastMessage()).toBe('Update 2 files: Anna Bach, Carl Bach');
    });

    it('falls back to the file list when some writes have no hint', async () => {
        await write('people/a.yaml', { kind: 'update_person', subject: 'Anna Bach' }, 'Anna Bach');
        await write('notes.txt', undefined, 'notes');
        await tx.flush();
        expect(await lastMessage()).toBe('Update 2 files: Anna Bach, notes');
    });

    it('truncates a long semantic message at 72 characters', async () => {
        await write('people/a.yaml', { kind: 'update_person', subject: 'A'.repeat(100) });
        await tx.flush();
        const message = await lastMessage();
        expect(message.length).toBeLessThanOrEqual(72);
        expect(message.endsWith('…')).toBe(true);
    });

    it('takes the hint from the write context when none is passed', async () => {
        await runWithWriteContext({ username: null }, async () => {
            setOperationHint({ kind: 'delete_story', subject: 'Old tale' });
            await tx.writeFile('stories/x.md', 'x', 'story x');
        });
        await tx.flush();
        expect(await lastMessage()).toBe('Delete story: Old tale');
    });

    it('prefers an explicit hint over the write context', async () => {
        await runWithWriteContext({ username: null }, async () => {
            setOperationHint({ kind: 'upload_media', subject: 'Context' });
            await write('a.txt', { kind: 'generic', subject: 'Explicit' });
        });
        await tx.flush();
        expect(await lastMessage()).toBe('Explicit');
    });

    describe('getPendingLabels', () => {
        it('lists the labels of queued writes once each, until they are committed', async () => {
            expect(tx.getPendingLabels()).toEqual([]);
            await write('people/a.yaml', undefined, 'Anna Bach');
            await write('people/b.yaml', undefined, 'Carl Bach');
            await write('people/a.yaml', undefined, 'Anna Bach');
            expect(tx.getPendingLabels()).toEqual(['Anna Bach', 'Carl Bach']);
            await tx.flush();
            expect(tx.getPendingLabels()).toEqual([]);
        });

        it('marks removals', async () => {
            await write('people/a.yaml', undefined, 'Anna Bach');
            await tx.flush();
            fs.unlinkSync(path.join(dir, 'people/a.yaml'));
            await tx.removeFile('people/a.yaml', 'Anna Bach');
            expect(tx.getPendingLabels()).toEqual(['Anna Bach (deleted)']);
        });
    });

    describe('setBatchHint', () => {
        it('stamps every queued write with one hint', async () => {
            await write('people/a.yaml', undefined, 'A');
            await write('people/b.yaml', { kind: 'create_person', subject: 'B' }, 'B');
            tx.setBatchHint({ kind: 'import_gedcom', subject: 'Bach-Family.ged', count: 2 });
            await tx.flush();
            expect(await messages()).toEqual(['Import 2 people from Bach-Family.ged']);
        });

        it('does not stamp writes queued afterwards', async () => {
            await write('people/a.yaml', undefined, 'A');
            tx.setBatchHint({ kind: 'import_gedcom', subject: 'x.ged', count: 1 });
            await write('people/b.yaml', undefined, 'B');
            await tx.flush();
            expect(await lastMessage()).toBe('Update 2 files: A, B');
        });

        it('stamps only the current author’s writes', async () => {
            await tx.writeFile('people/a.yaml', 'a', 'A', 'alice');
            await runWithWriteContext({ username: 'bob' }, async () => {
                await tx.writeFile('people/b.yaml', 'b', 'B');
                tx.setBatchHint({ kind: 'import_gedcom', subject: 'bob.ged', count: 1 });
            });
            await tx.flush();
            const log = await git.log({ fs, dir });
            const byAuthor = Object.fromEntries(log.map(c => [c.commit.author.name, c.commit.message.trim()]));
            expect(byAuthor).toEqual({ alice: 'Update 1 file: A', bob: 'Import 1 person from bob.ged' });
        });
    });

    describe('flush(messageOverride)', () => {
        it('uses the supplied message for that flush only', async () => {
            await write('a.txt', { kind: 'update_person', subject: 'A' });
            await tx.flush('Tidy up before the reunion');
            expect(await lastMessage()).toBe('Tidy up before the reunion');
            await write('b.txt', { kind: 'update_person', subject: 'B' });
            await tx.flush();
            expect(await lastMessage()).toBe('Update person: B');
        });

        it('ignores a blank override', async () => {
            await write('a.txt', { kind: 'update_person', subject: 'A' });
            await tx.flush('   ');
            expect(await lastMessage()).toBe('Update person: A');
        });
    });

    describe('withRepoLock', () => {
        it('commits pending writes first and holds new writes until it finishes', async () => {
            await write('a.txt', undefined, 'A');
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            let started!: () => void;
            const running = new Promise<void>(resolve => { started = resolve; });
            let sawPending: boolean | null = null;
            const locked = tx.withRepoLock(async () => {
                sawPending = tx.hasPending();
                started();
                await gate;
                return 'done';
            });
            await running;
            let written = false;
            const later = write('b.txt', undefined, 'B').then(() => { written = true; });
            await new Promise(r => setTimeout(r, 20));
            expect(written).toBe(false);
            release();
            expect(await locked).toBe('done');
            await later;
            expect(sawPending).toBe(false);
            expect(await messages()).toEqual(['Update 1 file: A']);
        });

        it('refuses when pending writes cannot be committed', async () => {
            await write('a.txt', undefined, 'A');
            fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
            let ran = false;
            await expect(tx.withRepoLock(async () => { ran = true; })).rejects.toThrow(/pending/);
            expect(ran).toBe(false);
            await git.init({ fs, dir }); // let afterEach's destroy commit
        });
    });
});
