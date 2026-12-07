import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EditCoordinator, contentVersion, ifMatchSatisfied, readVersioned } from '../../src/core/EditCoordinator';

describe('contentVersion', () => {
    it('is a 20-char hex hash that changes with the content', () => {
        expect(contentVersion('a')).toMatch(/^[0-9a-f]{20}$/);
        expect(contentVersion('a')).toBe(contentVersion(Buffer.from('a')));
        expect(contentVersion('a')).not.toBe(contentVersion('b'));
    });
});

describe('ifMatchSatisfied', () => {
    it('allows writes without a header', () => {
        expect(ifMatchSatisfied(undefined, 'v1')).toBe(true);
    });
    it('compares quoted, weak, listed and * tokens', () => {
        expect(ifMatchSatisfied('"v1"', 'v1')).toBe(true);
        expect(ifMatchSatisfied('W/"v1"', 'v1')).toBe(true);
        expect(ifMatchSatisfied('"v0", "v1"', 'v1')).toBe(true);
        expect(ifMatchSatisfied('*', 'v1')).toBe(true);
        expect(ifMatchSatisfied('"v0"', 'v1')).toBe(false);
    });
    it('with an unreadable file (no version) only * or no header allows the write', () => {
        expect(ifMatchSatisfied(undefined, null)).toBe(true);
        expect(ifMatchSatisfied('*', null)).toBe(true);
        expect(ifMatchSatisfied('"v1"', null)).toBe(false);
    });
});

describe('EditCoordinator', () => {
    it('serializes work per key and runs different keys in parallel', async () => {
        const ec = new EditCoordinator();
        const order: string[] = [];
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });

        const first = ec.runExclusive('a', async () => { order.push('a1 start'); await gate; order.push('a1 end'); });
        const second = ec.runExclusive('a', async () => { order.push('a2'); });
        await ec.runExclusive('b', async () => { order.push('b'); });
        expect(order).toEqual(['a1 start', 'b']);

        release();
        await Promise.all([first, second]);
        expect(order).toEqual(['a1 start', 'b', 'a1 end', 'a2']);
    });

    it('releases the lock when the work throws', async () => {
        const ec = new EditCoordinator();
        await expect(ec.runExclusive('a', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
        await expect(ec.runExclusive('a', async () => 'ok')).resolves.toBe('ok');
    });

    it('names the last writer only while their write is the current version', () => {
        const ec = new EditCoordinator();
        ec.recordWrite('people/x.yaml', 'v2', 'bob');
        expect(ec.modifiedBy('people/x.yaml', 'v2')).toBe('bob');
        expect(ec.modifiedBy('people/x.yaml', 'v3')).toBeNull();
        expect(ec.modifiedBy('people/y.yaml', 'v2')).toBeNull();
    });
});

describe('readVersioned', () => {
    it('reads files inside the root, and refuses paths that leave it', async () => {
        const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'read-versioned-'));
        try {
            const root = path.join(parent, 'data');
            fs.mkdirSync(path.join(root, 'people'), { recursive: true });
            fs.writeFileSync(path.join(root, 'people', 'a.yaml'), 'inside');
            fs.writeFileSync(path.join(parent, 'secret.txt'), 'outside');

            expect(await readVersioned(root, path.join(root, 'people', 'a.yaml')))
                .toEqual({ content: 'inside', version: contentVersion('inside') });
            // A relative data dir (DATA_DIR=./data) gives relative file paths, both relative to
            // the working directory, as path.join(dataDir, 'people', ...) builds them
            const relRoot = path.relative(process.cwd(), root);
            expect(await readVersioned(relRoot, path.join(relRoot, 'people', 'a.yaml')))
                .toEqual({ content: 'inside', version: contentVersion('inside') });
            expect(await readVersioned(root, path.join(root, 'people', '..', '..', 'secret.txt'))).toBeNull();
            expect(await readVersioned(relRoot, path.join(relRoot, '..', 'secret.txt'))).toBeNull();
            expect(await readVersioned(root, root)).toBeNull();
        } finally {
            fs.rmSync(parent, { recursive: true, force: true });
        }
    });
});
