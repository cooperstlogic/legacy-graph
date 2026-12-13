// GET /api/export/gedcom (SPECIFICATION.md §5.3, §6.14, §7.3).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';
import type { AppInstance } from '../../src/api/types';

const PASSWORD = 'gedcom-export-test-password';
const NOW = '2024-01-01T00:00:00.000Z';
const HAL = 'N_hal-exportly-1900-x-aaaaaaaa';
const WREN = 'N_wren-exportly-1902-x-bbbbbbbb';
const KIT = 'N_kit-exportly-1930-x-cccccccc';
const PIP = 'N_pip-exportly-1935-x-dddddddd';

function person(id: string, first: string, extra: Record<string, unknown> = {}) {
    return {
        version: '5.1', id, created: NOW, last_modified: NOW,
        names: [{ first, last: 'Exportly', primary: true }], sex: 'U', tags: [],
        relationships: { parents: [] }, events: [], assets: [], scrapbook_md: '',
        ...extra,
    };
}

const PEOPLE = [
    person(HAL, 'Hal', {
        sex: 'M',
        events: [
            { id: 'b-hal', type: 'birth', date: '3 MAR 1900', sort_date: '1900-03-03', location: { name: 'Oslo' } },
            { id: 'm-hal', type: 'marriage', date: '1925', sort_date: '1925-01-01', partner_id: WREN },
        ],
        scrapbook_md: 'Hal kept bees.\nAnd wrote letters.',
        _gedcom: { _EYES: 'Grey', _MILT: 'Navy' },
    }),
    person(WREN, 'Wren', {
        sex: 'F',
        events: [{ id: 'm-wren', type: 'marriage', date: '1925', sort_date: '1925-01-01', partner_id: HAL }],
    }),
    person(KIT, 'Kit', { relationships: { parents: [{ id: HAL, type: 'biological' }, { id: WREN, type: 'biological' }] } }),
    person(PIP, 'Pip', { private: true, relationships: { parents: [{ id: HAL, type: 'biological' }, { id: WREN, type: 'biological' }] } }),
];

type Body = { names: Array<{ first: string }>; id: string; private?: boolean; _gedcom?: Record<string, string>;
    relationships: { parents: Array<{ id: string }> }; scrapbook_md: string;
    _computed: { currentSpouse: { id: string } | null; children: string[] } };

describe('GEDCOM export API', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const cookie: Record<'admin' | 'editor' | 'viewer', string> = { admin: '', editor: '', viewer: '' };
    const authPath = () => path.join(dataDir, '_meta', 'auth.yaml');

    const exportAs = (role: keyof typeof cookie) => request.get('/api/export/gedcom').set('Cookie', cookie[role]);

    beforeAll(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gedcom-export-test-'));
        for (const dir of ['people', 'stories', 'assets', '_meta']) fs.mkdirSync(path.join(dataDir, dir));
        for (const p of PEOPLE) fs.writeFileSync(path.join(dataDir, 'people', `${p.id}.yaml`), yaml.dump(p));
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(authPath(), yaml.dump({
            jwt_secret: 'gedcom-export-test-jwt-secret-at-least-32-characters',
            users: [
                { username: 'ada', password_hash: hash, role: 'admin' },
                { username: 'ed', password_hash: hash, role: 'editor' },
                { username: 'vi', password_hash: hash, role: 'viewer' },
            ],
        }));

        server = await createServer({ logger: false, dataDir, commitDebounceMs: 0 });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);
        for (const [role, username] of [['admin', 'ada'], ['editor', 'ed'], ['viewer', 'vi']] as const) {
            const res = await request.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
            cookie[role] = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        }
    });

    afterAll(async () => {
        await server?.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('lets every role export', async () => {
        for (const role of ['viewer', 'editor', 'admin'] as const) {
            const res = await exportAs(role).expect(200);
            expect(res.text).toContain('0 HEAD');
            expect(res.text).toContain('1 NAME Hal /Exportly/');
        }
    });

    it('refuses signed-out requests and guests', async () => {
        await request.get('/api/export/gedcom').expect(401);
        await request.put('/api/auth/guest-access').set('Cookie', cookie.admin).send({ enabled: true }).expect(200);
        try {
            // A guest may read people, but not export the tree
            await request.get('/api/people').expect(200);
            await request.get('/api/export/gedcom').expect(401);
        } finally {
            await request.put('/api/auth/guest-access').set('Cookie', cookie.admin).send({ enabled: false }).expect(200);
        }
    });

    it('sends a dated UTF-8 GEDCOM attachment that is not cached', async () => {
        // The date is the server's at the time of the request: either side of a midnight
        const before = new Date().toISOString().slice(0, 10);
        const res = await exportAs('viewer').expect(200);
        const after = new Date().toISOString().slice(0, 10);
        expect(res.headers['content-type']).toBe('application/x-gedcom; charset=utf-8');
        expect([before, after].map(d => `attachment; filename="legacy-graph-${d}.ged"`))
            .toContain(res.headers['content-disposition']);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.text.charCodeAt(0)).not.toBe(0xfeff);
        expect(res.text).toContain('1 CHAR UTF-8');
        expect(res.text.trimEnd().endsWith('0 TRLR')).toBe(true);
    });

    it('includes private people, marked RESN privacy', async () => {
        const res = await exportAs('viewer').expect(200);
        const pip = res.text.slice(res.text.indexOf(`0 @${PIP}@ INDI`));
        expect(pip).toContain('1 NAME Pip /Exportly/');
        expect(pip.split('\n0 ')[0]).toContain('1 RESN privacy');
        expect(res.text.match(/^1 RESN privacy$/gm)).toHaveLength(1);
    });

    it('includes the scrapbook and _gedcom tags read from the person files', async () => {
        const res = await exportAs('viewer').expect(200);
        expect(res.text).toContain('1 NOTE Hal kept bees.\n2 CONT And wrote letters.');
        expect(res.text).toContain('1 _EYES Grey');
    });

    it('skips a person deleted while the export runs', async () => {
        const { graphEngine } = (server as AppInstance).appServices;
        const real = graphEngine.getGraph();
        // The export lists a person who is gone by the time their file is read
        const ghost = 'N_ghost-exportly-1999-x-eeeeeeee';
        const graph = new Proxy(real, {
            get(target, prop) {
                if (prop === 'forEachNode') {
                    return (cb: (id: string, attrs: Record<string, unknown>) => void) => {
                        real.forEachNode(cb);
                        cb(ghost, { type: 'person' });
                    };
                }
                const value = Reflect.get(target, prop);
                return typeof value === 'function' ? value.bind(target) : value;
            },
        });
        const spy = vi.spyOn(graphEngine, 'getGraph').mockReturnValue(graph);
        try {
            const res = await exportAs('viewer').expect(200);
            expect(res.text).not.toContain(ghost);
            expect(res.text).toContain('1 NAME Hal /Exportly/');
        } finally {
            spy.mockRestore();
        }
    });

    it('round-trips through GEDCOM import', async () => {
        const exported = (await exportAs('viewer').expect(200)).text;
        await request.post('/api/import/gedcom').set('Cookie', cookie.admin)
            .send({ gedcom: exported, mode: 'replace' }).expect(200);

        const list = await request.get('/api/people?limit=100').set('Cookie', cookie.viewer).expect(200);
        const items = list.body.people as Array<{ id: string; names: Array<{ first: string }> }>;
        expect(items.map(p => p.names[0].first).sort()).toEqual(['Hal', 'Kit', 'Pip', 'Wren']);
        const idOf = (first: string) => items.find(p => p.names[0].first === first)!.id;
        const get = async (first: string) =>
            (await request.get(`/api/people/${idOf(first)}`).set('Cookie', cookie.viewer).expect(200)).body as Body;

        const hal = await get('Hal');
        expect(hal._gedcom).toMatchObject({ _EYES: 'Grey', _MILT: 'Navy' });
        expect(hal.scrapbook_md).toBe('Hal kept bees.\nAnd wrote letters.');
        expect(hal._computed.currentSpouse?.id).toBe(idOf('Wren'));
        expect([...hal._computed.children].sort()).toEqual([idOf('Kit'), idOf('Pip')].sort());

        const kit = await get('Kit');
        expect(kit.relationships.parents.map(p => p.id).sort()).toEqual([idOf('Hal'), idOf('Wren')].sort());
        expect((await get('Pip')).private).toBe(true);
        expect((await get('Kit')).private).toBeUndefined();
    });

    it('answers 503 while the graph is loading', async () => {
        const { graphEngine } = (server as AppInstance).appServices;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const engine = graphEngine as unknown as { runWorker: (full: boolean) => Promise<unknown> };
        const runWorker = engine.runWorker.bind(graphEngine);
        const spy = vi.spyOn(engine, 'runWorker').mockImplementation(async (full) => { await gate; return runWorker(full); });
        const hydrating = graphEngine.hydrateInBackground({ forceFullRebuild: true });
        try {
            expect(graphEngine.hydrationState).toBe('loading');
            await exportAs('viewer').expect(503);
        } finally {
            release();
            spy.mockRestore();
            await hydrating;
        }
        await exportAs('viewer').expect(200);
    });
});
