import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { createServer } from '../../src/server';
import supertest from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

/** GET /api/people sorts by every column of the People page (§5.1, §6.6). Invented names. */
describe('GET /api/people sorting', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;

    interface Seed { first?: string; last?: string; birth?: [string, string | null]; death?: [string, string | null]; tags?: string[] }

    // Created in an order that matches none of the sorts
    const PEOPLE: Seed[] = [
        { first: 'Quillon', last: 'marrowby', birth: ['3 MAR 1901', '1901-03-03'], death: ['1 JAN 1950', '1950-01-01'], tags: ['weaver'] },
        { first: 'Ottiline', last: 'Zephyrine', birth: ['12 JAN 1850', '1850-01-12'], tags: ['Baker', 'sailor'] },
        { first: 'Barnaby', last: 'Marrowby', birth: ['about 1799', '1799-01-01'], death: ['30 DEC 1820', '1820-12-30'], tags: ['baker', 'miller'] },
        // No surname, no dates, no tags
        { first: 'Isolde' },
        // A birth date nobody could parse
        { first: 'Perpetua', last: 'Élan', birth: ['in the great flood', null] },
    ];

    beforeAll(async () => {
        dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'people-sort-test-')));
        fs.mkdirSync(path.join(dataDir, 'people'), { recursive: true });
        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);
        for (const p of PEOPLE) {
            const events = (['birth', 'death'] as const).flatMap(type => {
                const d = p[type];
                return d ? [{ id: `${p.first}-${type}`, type, date: d[0], sort_date: d[1] }] : [];
            });
            const res = await request.post('/api/people').send({
                names: [{ first: p.first, last: p.last ?? '', primary: true }], sex: 'U', events, tags: p.tags ?? [],
            });
            expect(res.status, JSON.stringify(res.body)).toBe(201);
        }
    });

    afterAll(async () => {
        await server.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const order = async (sort: string, dir: 'asc' | 'desc') => {
        const res = await request.get('/api/people').query({ sort, order: dir });
        expect(res.status).toBe(200);
        return res.body.people.map((p: { names: Array<{ first: string }> }) => p.names[0].first);
    };

    it('by name: last name then first, ignoring case and accents; a single name sorts as it reads', async () => {
        expect(await order('name', 'asc')).toEqual(['Perpetua', 'Isolde', 'Barnaby', 'Quillon', 'Ottiline']);
        expect(await order('name', 'desc')).toEqual(['Ottiline', 'Quillon', 'Barnaby', 'Isolde', 'Perpetua']);
    });

    it('by birth and death: in time order, not by the text of the date; the undated last both ways', async () => {
        const undated = ['Isolde', 'Perpetua'];
        const asc = await order('birthDate', 'asc');
        expect(asc.slice(0, 3)).toEqual(['Barnaby', 'Ottiline', 'Quillon']);
        expect(asc.slice(3).sort()).toEqual(undated);
        const desc = await order('birthDate', 'desc');
        expect(desc.slice(0, 3)).toEqual(['Quillon', 'Ottiline', 'Barnaby']);
        expect(desc.slice(3).sort()).toEqual(undated);
        expect((await order('deathDate', 'asc')).slice(0, 2)).toEqual(['Barnaby', 'Quillon']);
        expect((await order('deathDate', 'desc')).slice(0, 2)).toEqual(['Quillon', 'Barnaby']);
    });

    it('by tags: alphabetical in the order shown, ignoring case; the untagged last both ways', async () => {
        const untagged = ['Isolde', 'Perpetua'];
        const asc = await order('tags', 'asc');
        expect(asc.slice(0, 3)).toEqual(['Barnaby', 'Ottiline', 'Quillon']);
        expect(asc.slice(3).sort()).toEqual(untagged);
        const desc = await order('tags', 'desc');
        expect(desc.slice(0, 3)).toEqual(['Quillon', 'Ottiline', 'Barnaby']);
        expect(desc.slice(3).sort()).toEqual(untagged);
    });

    it('pages through ties without repeating or missing anyone', async () => {
        // Everyone has 0 assets
        const seen: string[] = [];
        for (let offset = 0; offset < PEOPLE.length; offset += 2) {
            const res = await request.get('/api/people').query({ sort: 'assetCount', order: 'desc', limit: 2, offset });
            seen.push(...res.body.people.map((p: { names: Array<{ first: string }> }) => p.names[0].first));
        }
        expect(seen).toEqual(['Perpetua', 'Isolde', 'Barnaby', 'Quillon', 'Ottiline']);
    });

    it('still returns the dates as written, and no sort keys', async () => {
        const res = await request.get('/api/people').query({ sort: 'birthDate', order: 'asc' });
        expect(res.body.people[0].birthDate).toBe('about 1799');
        expect(Object.keys(res.body.people[0]).sort()).toEqual(
            ['assetCount', 'birthDate', 'deathDate', 'id', 'last_modified', 'names', 'sex', 'tags']);
    });

    it('GET /api/search gives the dates as written too, as the list does', async () => {
        for (const [name, birth, death] of [['Quillon', '3 MAR 1901', '1 JAN 1950'], ['Barnaby', 'about 1799', '30 DEC 1820']]) {
            const res = await request.get('/api/search').query({ q: name });
            expect(res.status).toBe(200);
            const found = res.body.people.find((p: { names: Array<{ first: string }> }) => p.names[0].first === name);
            expect(found).toMatchObject({ birthDate: birth, deathDate: death });
        }
    });
});
