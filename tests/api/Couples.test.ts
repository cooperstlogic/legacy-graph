// Couple events (SPECIFICATION.md §5.5): a marriage or divorce is kept the same in both files.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { FastifyInstance } from 'fastify';
import { createServer } from '../../src/server';
import { loadYaml } from '../../src/core/yaml';
import type { AppInstance } from '../../src/api/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ev = Record<string, any>;

describe('couple events', () => {
    let server: FastifyInstance;
    let dir: string;

    const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
        const r = await server.inject({ method, url, ...(payload && { payload }) });
        return { status: r.statusCode, body: r.body ? r.json() : null };
    };
    const create = async (more: object = {}): Promise<string> =>
        (await call('POST', '/api/people', { names: [{ first: 'Test', last: 'Person' }], sex: 'U', ...more })).body.id;
    const couple = async () => [await create(), await create()];
    const get = async (id: string) => (await call('GET', `/api/people/${id}`)).body;
    const put = (id: string, body: object) => call('PUT', `/api/people/${id}`, body);
    const file = (id: string) => loadYaml(fs.readFileSync(path.join(dir, 'people', `${id}.yaml`), 'utf8')) as Ev;
    const marriage = (partner_id: string, more: Ev = {}): Ev => ({ type: 'marriage', partner_id, date: '1900', sort_date: '1900-01-01', ...more });
    /** Puts events in one person's file only, as a hand edit does. */
    const handEdit = async (id: string, events: Ev[]) => {
        const { graphEngine } = (server as AppInstance).appServices;
        const filePath = path.join(dir, 'people', `${id}.yaml`);
        const { dumpYaml } = await import('../../src/core/yaml');
        fs.writeFileSync(filePath, dumpYaml({ ...file(id), events }));
        await (graphEngine as any).selfWrites?.clear?.();
        await graphEngine.hydrate({ forceFullRebuild: true } as any);
    };
    /** The two copies are the same but for who the partner is. */
    const expectSame = (a: string, b: string, type = 'marriage') => {
        const [x, y] = [file(a), file(b)].map(p => p.events.filter((e: Ev) => e.type === type));
        expect(x).toHaveLength(1);
        expect(y).toHaveLength(1);
        expect(x[0].partner_id).toBe(b);
        expect(y[0].partner_id).toBe(a);
        expect({ ...x[0], partner_id: '' }).toEqual({ ...y[0], partner_id: '' });
        return x[0] as Ev;
    };

    beforeAll(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'couples-test-'));
        fs.mkdirSync(path.join(dir, 'people'));
        server = await createServer({ logger: false, dataDir: dir, rateLimit: { max: 100_000, timeWindow: '1 minute' } });
        await server.ready();
    });
    afterAll(async () => {
        await server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('adds, changes and removes the partner\'s copy with everything in it', async () => {
        const [a, b] = await couple();
        const added = await put(a, { events: [marriage(b, { description: 'By the river', location: { name: 'Millbrook' }, site_name: 'Chapel', assets: ['wedding.png'] })] });
        expect(added.status).toBe(200);
        expect(added.body._also_changed).toEqual([b]);
        const event = expectSame(a, b);
        expect(event).toMatchObject({ description: 'By the river', site_name: 'Chapel', assets: ['wedding.png'] });
        expect(file(b).assets).toContain('wedding.png');
        expect((await get(b))._computed.allSpouses).toMatchObject([{ id: a, status: 'married' }]);

        // Changed from the other side
        const [theirs] = file(b).events;
        await put(b, { events: [{ ...theirs, description: 'In the chapel', status: 'divorced', assets: [], date: '1901', sort_date: '1901-01-01' }] });
        expect(expectSame(a, b)).toMatchObject({ description: 'In the chapel', status: 'divorced', assets: [], date: '1901' });

        await put(a, { events: [] });
        expect(file(b).events).toEqual([]);
        expect((await get(b))._computed.allSpouses).toEqual([]);
    });

    it('moves the event when another partner is chosen, and leaves other events alone', async () => {
        const [a, b] = await couple();
        const c = await create({ events: [{ type: 'birth', date: '1870', sort_date: '1870-01-01' }] });
        await put(a, { events: [marriage(b)] });
        const moved = await put(a, { events: [{ ...file(a).events[0], partner_id: c }] });
        expect(moved.body._also_changed.sort()).toEqual([b, c].sort());
        expect(file(b).events).toEqual([]);
        expect(file(c).events.map((e: Ev) => e.type)).toEqual(['birth', 'marriage']);
        // An unrelated save touches nobody else
        const before = file(c);
        const tagged = await put(a, { tags: ['miller'] });
        expect(tagged.body._also_changed).toBeUndefined();
        expect(file(c)).toEqual(before);
    });

    it('keeps a marriage and a divorce of the same couple, and a second marriage, apart', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b), { type: 'divorce', partner_id: b, date: '1910', sort_date: '1910-01-01' }] });
        await put(a, { events: [...file(a).events, marriage(b, { date: '1920', sort_date: '1920-01-01' })] });
        expect(file(b).events.map((e: Ev) => `${e.type} ${e.date}`)).toEqual(['marriage 1900', 'divorce 1910', 'marriage 1920']);
        await put(b, { events: file(b).events.slice(0, 2) });
        expect(file(a).events.map((e: Ev) => `${e.type} ${e.date}`)).toEqual(['marriage 1900', 'divorce 1910']);
        expect((await get(a))._computed.allSpouses[0].status).toBe('divorced');
        const { edges } = (await call('GET', '/api/graph')).body;
        expect(edges.filter((e: Ev) => e.type === 'spouse' && [e.source, e.target].includes(a))).toMatchObject([{ status: 'divorced' }]);
    });

    it('a new person\'s marriage is saved on the partner too', async () => {
        const b = await create();
        const a = await create({ events: [marriage(b)] });
        expectSame(a, b);
    });

    it('joins copies that differed (imports, hand edits) without losing either text or photos', async () => {
        const [a, b] = await couple();
        await handEdit(a, [marriage(b, { id: 'one', description: 'Her note', assets: ['a.png'] })]);
        await handEdit(b, [marriage(a, { id: 'two', description: 'His note', assets: ['b.png'], site_name: 'Chapel' })]);
        const [mine] = (await get(a)).events;
        await put(a, { events: [{ ...mine, date: '1902', sort_date: '1902-01-01' }] });
        const event = expectSame(a, b);
        expect(event).toMatchObject({ date: '1902', site_name: 'Chapel', description: 'Her note\n\nHis note', assets: ['a.png', 'b.png'] });
        expect(file(a).assets).toContain('b.png');
    });

    it('a marriage only one of them had is shared when it is next changed, or entered on the other page', async () => {
        const [a, b] = await couple();
        await handEdit(a, [marriage(b, { id: 'solo', description: 'Her note' })]);
        expect((await get(b))._computed.allSpouses).toMatchObject([{ id: a }]);
        await put(b, { events: [marriage(a, { date: '', sort_date: null })] });
        expect(expectSame(a, b)).toMatchObject({ date: '1900', description: 'Her note' });
    });

    it('shares a file uploaded to the event, and unlinks it from both', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b)] });
        const eventId = file(a).events[0].id;
        const boundary = 'x';
        const res = await server.inject({
            method: 'PUT', url: `/api/people/${a}/events/${eventId}/media`,
            headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
            payload: `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="vows.txt"\r\nContent-Type: text/plain\r\n\r\nvows\r\n--${boundary}--\r\n`,
        });
        expect(res.statusCode).toBe(200);
        const { filename } = res.json();
        expect(expectSame(a, b).assets).toEqual([filename]);
        expect(file(b).assets).toContain(filename);
        expect((await call('DELETE', `/api/people/${b}/assets/link/${filename}`)).status).toBe(204);
        expect(expectSame(a, b).assets).toEqual([]);
    });

    it('refuses impossible partners and parents, but not other edits of someone who has them', async () => {
        const [a, b] = await couple();
        for (const events of [[marriage(a)], [marriage('N_nobody')]]) {
            expect(await put(a, { events })).toMatchObject({ status: 400, body: { code: 'VALIDATION_ERROR' } });
        }
        const parent = (id: string) => ({ id, type: 'biological' });
        for (const parents of [[parent(a)], [parent(b), parent(b)]]) {
            expect(await put(a, { relationships: { parents } })).toMatchObject({ status: 400, body: { code: 'VALIDATION_ERROR' } });
        }
        expect(file(a).events).toEqual([]);
        await handEdit(a, [marriage('N_nobody', { id: 'x' })]);
        expect((await put(a, { events: (await get(a)).events, tags: ['ok'] })).status).toBe(200);
    });

    it('a deleted partner is no longer a spouse, and the graph has no line to them', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b)] });
        await call('DELETE', `/api/people/${b}`);
        expect((await get(a))._computed.allSpouses).toEqual([]);
        const { nodes, edges } = (await call('GET', '/api/graph')).body;
        const ids = new Set(nodes.map((n: Ev) => n.id));
        expect(edges.filter((e: Ev) => !ids.has(e.source) || !ids.has(e.target))).toEqual([]);
        // Other edits of the person left behind still save
        expect((await put(a, { tags: ['alone'] })).status).toBe(200);
    });

    it('changes neither file when the second write fails', async () => {
        const [a, b] = await couple();
        const before = [file(a).events, file(b)];
        const { txManager } = (server as AppInstance).appServices;
        const write = txManager.writeFile.bind(txManager);
        const spy = vi.spyOn(txManager, 'writeFile').mockImplementation(async (...args) => {
            if (args[0].includes(a)) throw new Error('disk full');
            return write(...args);
        });
        const failed = await put(a, { events: [marriage(b)] });
        spy.mockRestore();
        expect(failed.status).toBeGreaterThanOrEqual(400);
        expect([file(a).events, file(b)]).toEqual(before);
        expect((await get(b)).events).toEqual([]);
        expect((await get(b))._computed.allSpouses).toEqual([]);
    });

    it('refuses to change a couple event when the partner\'s file can\'t be read', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b, { assets: ['x.png'] })], assets: ['x.png'] });
        const filePath = path.join(dir, 'people', `${b}.yaml`);
        const text = fs.readFileSync(filePath, 'utf8');
        fs.writeFileSync(filePath, '{ broken: [');
        const before = file(a);
        const unreadable = { status: 409, body: { code: 'PERSON_FILE_UNREADABLE' } };
        expect(await put(a, { events: [] })).toMatchObject(unreadable);
        expect(await call('DELETE', `/api/people/${a}/assets/link/x.png`)).toMatchObject(unreadable);
        expect(file(a)).toEqual(before);
        expect((await put(a, { tags: ['still editable'] })).status).toBe(200);
        fs.writeFileSync(filePath, text);
    });

    it('restoring one person to an earlier version puts the marriage back as it was for both', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b)] });
        const ref = (await call('POST', '/api/system/commit', {})).body.hash;
        expect(ref).toBeTruthy();
        await put(a, { events: [] });
        expect(file(b).events).toEqual([]);
        const restored = await call('POST', '/api/system/restore', { scope: 'person', personId: a, ref, confirm: true });
        expect(restored.status).toBe(200);
        expectSame(a, b);
        // Deleted, then brought back
        await call('DELETE', `/api/people/${a}`);
        expect((await call('POST', '/api/system/restore', { scope: 'person', personId: a, ref, confirm: true })).status).toBe(200);
        expectSame(a, b);
        expect((await get(b))._computed.allSpouses).toMatchObject([{ id: a, status: 'married' }]);
    });

    it('one save is one commit, named after the person edited', async () => {
        const [a, b] = await couple();
        await call('POST', '/api/system/commit', {});
        await put(a, { events: [marriage(b)] });
        await call('POST', '/api/system/commit', {});
        const [last] = (await call('GET', '/api/system/git-log?limit=1')).body.commits;
        expect(last.message).toBe('Update person: Test Person — events');
        expect(last.filesChanged).toBe(2);
    });

    it('saves from both sides at once don\'t block each other, and leave the copies the same', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b)] });
        const [mine, theirs] = [file(a).events[0], file(b).events[0]];
        const results = await Promise.all(Array.from({ length: 6 }, (_, i) => i % 2
            ? put(a, { events: [{ ...mine, description: `a${i}` }] })
            : put(b, { events: [{ ...theirs, site_name: `b${i}` }] })));
        expect(results.map(r => r.status)).toEqual(Array(6).fill(200));
        expectSame(a, b);
    });

    describe('copies that differed', () => {
        it('an edit changes only what it set: each keeps its own date, place and status, and gaps are filled', async () => {
            const [a, b] = await couple();
            await handEdit(a, [marriage(b, { id: 'm', location: { name: 'Millbrook' } })]);
            await handEdit(b, [marriage(a, { id: 'm', date: '5 May 1900', sort_date: '1900-05-05', status: 'divorced', location: { name: 'Ashford' }, site_name: 'Chapel' })]);
            const [mine] = (await get(a)).events;
            expect((await put(a, { events: [{ ...mine, description: 'A note' }] })).status).toBe(200);
            expect(file(a).events[0]).toMatchObject({ date: '1900', status: 'married', location: { name: 'Millbrook' }, site_name: 'Chapel', description: 'A note' });
            expect(file(b).events[0]).toMatchObject({ date: '5 May 1900', sort_date: '1900-05-05', status: 'divorced', location: { name: 'Ashford' }, site_name: 'Chapel', description: 'A note' });
            for (const id of [a, b]) expect((await get(id))._computed.allSpouses).toMatchObject([{ status: 'divorced' }]);
        });

        it('the start and end of a range stay together', async () => {
            const [a, b] = await couple();
            await handEdit(a, [marriage(b, { id: 'm', date: '1920', sort_date: '1920-01-01' })]);
            await handEdit(b, [marriage(a, { id: 'm', end_date: '1905', sort_end_date: '1905-01-01' })]);
            const [mine] = (await get(a)).events;
            expect((await put(a, { events: [{ ...mine, description: 'A note' }] })).status).toBe(200);
            expect(file(a).events[0].sort_end_date).toBeUndefined();
            expect(file(b).events[0]).toMatchObject({ sort_date: '1900-01-01', sort_end_date: '1905-01-01', description: 'A note' });
            // A change of the dates sets all of them on both
            await put(a, { events: [{ ...file(a).events[0], date: '1921', sort_date: '1921-01-01' }] });
            expect(expectSame(a, b).sort_end_date).toBeUndefined();
        });

        it('marriages of different years are different marriages', async () => {
            const [a, b] = await couple();
            await handEdit(a, [marriage(b, { id: 'first' })]);
            await handEdit(b, [marriage(a, { id: 'second', date: '1920', sort_date: '1920-01-01', description: 'Again' })]);
            const theirs = file(b).events;
            const [mine] = (await get(a)).events;
            await put(a, { events: [{ ...mine, description: 'A note' }] });
            expect(file(b).events).toEqual(theirs);
            await put(a, { events: [] });
            expect(file(b).events).toEqual(theirs);
            // Correcting the year makes them the same marriage
            await handEdit(a, [marriage(b, { id: 'first' })]);
            await put(a, { events: [{ ...(await get(a)).events[0], date: '1920', sort_date: '1920-01-01' }] });
            expect(expectSame(a, b).description).toBe('Again');
        });
    });

    it('restoring one person leaves the marriage their partner had at that time', async () => {
        const [a, b] = await couple();
        await handEdit(b, [marriage(a, { id: 'his', description: 'His note' })]);
        await put(b, { tags: ['saved'] });
        const ref = (await call('POST', '/api/system/commit', {})).body.hash;
        expect(file(a).events).toEqual([]);
        await put(b, { events: [{ ...file(b).events[0], site_name: 'Chapel' }] });
        expectSame(a, b);
        expect((await call('POST', '/api/system/restore', { scope: 'person', personId: a, ref, confirm: true })).status).toBe(200);
        expect(file(a).events).toEqual([]);
        expect(file(b).events).toMatchObject([{ id: 'his', description: 'His note' }]);
    });

    it('restoring one person puts a marriage back in place of the one entered since, not beside it', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b, { id: 'm1', description: 'First text' })] });
        const ref = (await call('POST', '/api/system/commit', {})).body.hash;
        const restore = async () =>
            expect((await call('POST', '/api/system/restore', { scope: 'person', personId: a, ref, confirm: true })).status).toBe(200);
        await put(a, { events: [] });
        await put(a, { events: [marriage(b, { id: 'm2', description: 'Second text' })] });
        await restore();
        expect(expectSame(a, b)).toMatchObject({ id: 'm1', description: 'First text' });
        // Copies with an id each, as older imports made them
        await handEdit(b, [{ ...file(b).events[0], id: 'theirs' }]);
        await put(b, { events: [{ ...(await get(b)).events[0], site_name: 'Chapel' }] });
        expect(file(a).events[0].id).toBe('theirs');
        await restore();
        expect(expectSame(a, b).id).toBe('m1');
        await put(a, { events: [] });
        expect(file(b).events).toEqual([]);
    });

    it('a private person\'s photo of the marriage is not put in the public partner\'s gallery', async () => {
        const [a, b] = await couple();
        await put(b, { private: true });
        await put(b, { events: [marriage(a, { assets: ['his.png'] })], assets: ['his.png'] });
        expect(expectSame(a, b).assets).toEqual(['his.png']);
        expect(file(a).assets).toEqual([]);
        // Nor when the public one's page is saved, and their own photos do go to the private one
        await put(a, { events: [{ ...file(a).events[0], assets: ['his.png', 'hers.png'] }], assets: ['hers.png'] });
        expect(file(a).assets).toEqual(['hers.png']);
        expect(file(b).assets).toEqual(['his.png', 'hers.png']);
        await call('DELETE', `/api/people/${b}/assets/link/his.png`);
        expect(JSON.stringify(file(a))).not.toContain('his.png');
    });

    describe('the partner\'s file on disk', () => {
        const editFile = async (id: string, change: object) => {
            const { dumpYaml } = await import('../../src/core/yaml');
            const filePath = path.join(dir, 'people', `${id}.yaml`);
            const text = dumpYaml({ ...file(id), ...change });
            fs.writeFileSync(filePath, text);
            return text;
        };

        it('a hand edit made just before the save is kept', async () => {
            const [a, b] = await couple();
            await editFile(b, { tags: ['by hand'] });
            expect((await put(a, { events: [marriage(b)] })).status).toBe(200);
            expect(file(b)).toMatchObject({ tags: ['by hand'], events: [{ type: 'marriage' }] });
            expect((await get(b)).tags).toEqual(['by hand']);
        });

        it('a file with an invalid value is not overwritten', async () => {
            const [a, b] = await couple();
            const text = await editFile(b, { sex: 'female', tags: ['by hand'] });
            expect(await put(a, { events: [marriage(b)] })).toMatchObject({ status: 409, body: { code: 'PERSON_FILE_UNREADABLE' } });
            expect(fs.readFileSync(path.join(dir, 'people', `${b}.yaml`), 'utf8')).toBe(text);
            expect(file(a).events).toEqual([]);
        });

        it.each(['partner', 'person'])('a write of the %s that stops partway is undone', async (which) => {
            const [a, b] = await couple();
            const before = [file(a), file(b)];
            const target = which === 'partner' ? b : a;
            const { txManager } = (server as AppInstance).appServices;
            const write = txManager.writeFile.bind(txManager);
            let failed = false;
            const spy = vi.spyOn(txManager, 'writeFile').mockImplementation(async (...args) => {
                if (failed || !args[0].includes(target)) return write(...args);
                failed = true;
                fs.writeFileSync(path.join(dir, args[0]), '');
                throw new Error('disk full');
            });
            const result = await put(a, { events: [marriage(b)] });
            spy.mockRestore();
            expect(result.status).toBeGreaterThanOrEqual(400);
            expect([file(a), file(b)]).toEqual(before);
        });

        it('a partner deleted during the save stays deleted', async () => {
            const [a, b] = await couple();
            const { txManager } = (server as AppInstance).appServices;
            const write = txManager.writeFile.bind(txManager);
            let deletion: Promise<unknown> | undefined;
            const spy = vi.spyOn(txManager, 'writeFile').mockImplementation(async (...args) => {
                if (!deletion && args[0].includes(b)) {
                    deletion = call('DELETE', `/api/people/${b}`);
                    await new Promise(resolve => setTimeout(resolve, 50));
                }
                return write(...args);
            });
            await put(a, { events: [marriage(b)] });
            await deletion;
            spy.mockRestore();
            expect(fs.existsSync(path.join(dir, 'people', `${b}.yaml`))).toBe(false);
            expect((await call('GET', `/api/people/${b}`)).status).toBe(404);
        });
    });

    it('an event whose partner is gone can still be changed', async () => {
        const [a, b] = await couple();
        await put(a, { events: [marriage(b)] });
        await call('DELETE', `/api/people/${b}`);
        const [event] = (await get(a)).events;
        expect((await put(a, { events: [{ ...event, date: '1901', sort_date: '1901-01-01' }] })).status).toBe(200);
    });
});
