// tests/api/Concurrency.test.ts — optimistic concurrency (SPECIFICATION.md §5.5)
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import bcrypt from 'bcryptjs';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { createServer } from '../../src/server';
import { dumpYaml } from '../../src/core/yaml';
import type { AppInstance } from '../../src/api/types';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const PASSWORD = 'correct horse battery staple';

function versionOfFile(file: string): string {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 20);
}

const HAND_NAMED_ID = 'N_hand-named-1900-x-abcd1234';

const PNG_1PX = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
);

describe('Optimistic concurrency (§5.5)', () => {
    const dataDir = createFixtureDataDir('concurrency-test');
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let aliceCookie: string;
    let bobCookie: string;

    beforeAll(async () => {
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        fs.mkdirSync(path.join(dataDir, 'stories'), { recursive: true });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), dumpYaml({
            jwt_secret: 'x'.repeat(48),
            session_expiry: '24h',
            users: [
                { username: 'alice', password_hash: hash },
                { username: 'bob', password_hash: hash },
            ],
        }));
        // A person whose file name is not its id (renamed by hand, or written by another tool)
        fs.writeFileSync(path.join(dataDir, 'people', 'hand-named.yaml'), dumpYaml({
            version: '5.1',
            id: HAND_NAMED_ID,
            created: '2026-01-01T00:00:00.000Z',
            last_modified: '2026-01-01T00:00:00.000Z',
            names: [{ first: 'Hand', last: 'Named', primary: true }],
            sex: 'F',
            events: [],
            relationships: { parents: [] },
            assets: [],
            tags: [],
        }));
        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);

        const login = async (username: string) => {
            const res = await request.post('/api/auth/login').send({ username, password: PASSWORD });
            expect(res.status).toBe(200);
            return (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        };
        aliceCookie = await login('alice');
        bobCookie = await login('bob');
    });

    afterAll(async () => {
        await server.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    async function createPerson(first: string): Promise<string> {
        const res = await request.post('/api/people').set('Cookie', aliceCookie).send({
            names: [{ first, last: 'Conflict', type: 'birth' }],
            sex: 'F',
        });
        expect(res.status).toBe(201);
        return res.body.id;
    }

    async function createStory(title: string): Promise<string> {
        const res = await request.post('/api/stories').set('Cookie', aliceCookie)
            .send({ title, content: 'First draft.' });
        expect(res.status).toBe(201);
        return res.body.id;
    }

    const personFile = (id: string) => path.join(dataDir, 'people', `${id}.yaml`);
    const storyFile = (id: string) => path.join(dataDir, 'stories', `${id}.md`);

    // ── Reads ────────────────────────────────────────────────────────────────

    it('GET person returns _version and a matching strong ETag, hashed from the file bytes', async () => {
        const id = await createPerson('Reader');
        const res = await request.get(`/api/people/${id}`).set('Cookie', aliceCookie);
        expect(res.status).toBe(200);
        expect(res.body._version).toBe(versionOfFile(personFile(id)));
        expect(res.headers.etag).toBe(`"${res.body._version}"`);
    });

    it('GET story returns _version and a matching ETag', async () => {
        const id = await createStory('Reader story');
        const res = await request.get(`/api/stories/${id}`).set('Cookie', aliceCookie);
        expect(res.status).toBe(200);
        expect(res.body._version).toBe(versionOfFile(storyFile(id)));
        expect(res.headers.etag).toBe(`"${res.body._version}"`);
    });

    it('POST responses carry the new version', async () => {
        const res = await request.post('/api/stories').set('Cookie', aliceCookie).send({ title: 'Fresh' });
        expect(res.body._version).toBe(versionOfFile(storyFile(res.body.id)));
        expect(res.headers.etag).toBe(`"${res.body._version}"`);
        expect(res.headers['x-previous-version']).toBeUndefined();

        const p = await request.post('/api/people').set('Cookie', aliceCookie)
            .send({ names: [{ first: 'Fresh', last: 'Person', type: 'birth' }], sex: 'M' });
        expect(p.body._version).toBe(versionOfFile(personFile(p.body.id)));
    });

    // ── Person PUT ───────────────────────────────────────────────────────────

    it('PUT person with a matching If-Match succeeds and reports old and new versions', async () => {
        const id = await createPerson('Match');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;

        const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v1}"`).send({ tags: ['one'] });
        expect(res.status).toBe(200);
        expect(res.body._version).toBe(versionOfFile(personFile(id)));
        expect(res.body._version).not.toBe(v1);
        expect(res.headers.etag).toBe(`"${res.body._version}"`);
        expect(res.headers['x-previous-version']).toBe(`"${v1}"`);
    });

    it('PUT person with a stale If-Match returns 409 CONFLICT with current state and who changed it, and writes nothing', async () => {
        const id = await createPerson('Stale');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;

        const bobSave = await request.put(`/api/people/${id}`).set('Cookie', bobCookie)
            .set('If-Match', `"${v1}"`).send({ scrapbook_md: 'Bob was here' });
        expect(bobSave.status).toBe(200);
        const afterBob = fs.readFileSync(personFile(id), 'utf8');

        const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v1}"`).send({ scrapbook_md: 'Alice overwrote' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('CONFLICT');
        expect(res.body.modified_by).toBe('bob');
        expect(res.body.modified_at).toBe(bobSave.body.last_modified);
        expect(res.body.current._version).toBe(bobSave.body._version);
        expect(res.body.current.scrapbook_md).toBe('Bob was here');
        expect(res.body.current._computed).toBeDefined();
        expect(fs.readFileSync(personFile(id), 'utf8')).toBe(afterBob);
    });

    it('ignores W/ prefixes, lists and * in If-Match', async () => {
        const id = await createPerson('Weak');
        let v = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;

        let res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `W/"${v}"`).send({ tags: ['weak'] });
        expect(res.status).toBe(200);
        v = res.body._version;

        res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"nope", "${v}"`).send({ tags: ['list'] });
        expect(res.status).toBe(200);

        res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', '*').send({ tags: ['star'] });
        expect(res.status).toBe(200);
    });

    it('PUT person without If-Match still succeeds (last write wins)', async () => {
        const id = await createPerson('NoHeader');
        const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie).send({ tags: ['x'] });
        expect(res.status).toBe(200);
    });

    it('does not persist _version, _computed or timeline from a PUT body', async () => {
        const id = await createPerson('Echo');
        const full = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body;
        const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${full._version}"`).send({ ...full, tags: ['echo'] });
        expect(res.status).toBe(200);
        const yaml = fs.readFileSync(personFile(id), 'utf8');
        expect(yaml).not.toMatch(/_version|_computed|timeline/);
    });

    it('a watcher re-read of the server\'s own write does not change the version', async () => {
        const id = await createPerson('Watcher');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;
        const saved = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v1}"`).send({ tags: ['self'] });
        const v2 = saved.body._version;

        // Simulate the watcher processing the self-write (as if dedup had missed it)
        const { graphEngine } = (server as AppInstance).appServices;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- exercising the private watcher handler
        await (graphEngine as any).handleFileUpdate(fs.realpathSync(personFile(id)));
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (graphEngine as any).handleFileUpdate(fs.realpathSync(personFile(id)));

        const again = await request.get(`/api/people/${id}`).set('Cookie', aliceCookie);
        expect(again.body._version).toBe(v2);
        const next = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v2}"`).send({ tags: ['self', 'again'] });
        expect(next.status).toBe(200);
    });

    it('a hand edit of the file makes the old version stale, with modified_by null', async () => {
        const id = await createPerson('HandEdit');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;
        fs.appendFileSync(personFile(id), '# edited by hand\n');

        const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v1}"`).send({ tags: ['late'] });
        expect(res.status).toBe(409);
        expect(res.body.modified_by).toBeNull();
    });

    it('concurrent PUTs with the same If-Match: exactly one succeeds', async () => {
        const id = await createPerson('Race');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;
        const results = await Promise.all(['a', 'b', 'c', 'd'].map(tag =>
            request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
                .set('If-Match', `"${v1}"`).send({ tags: [tag] })));
        const statuses = results.map(r => r.status).sort();
        expect(statuses).toEqual([200, 409, 409, 409]);
    });

    it('PUT returns 404 for unknown people even with If-Match', async () => {
        const res = await request.put('/api/people/N_missing').set('Cookie', aliceCookie)
            .set('If-Match', '"abc"').send({ tags: [] });
        expect(res.status).toBe(404);
    });

    it('a failed create leaves no person behind in the graph', async () => {
        const { graphEngine, txManager } = (server as AppInstance).appServices;
        const before = graphEngine.getGraph().order;
        const spy = vi.spyOn(txManager, 'writeFile').mockRejectedValueOnce(new Error('disk full'));
        try {
            const res = await request.post('/api/people').set('Cookie', aliceCookie)
                .send({ names: [{ first: 'Ghost', last: 'Person', type: 'birth' }], sex: 'M' });
            expect(res.status).toBe(400);
        } finally {
            spy.mockRestore();
        }
        expect(graphEngine.getGraph().order).toBe(before);
        const list = await request.get('/api/people?limit=1000').set('Cookie', aliceCookie);
        expect(JSON.stringify(list.body)).not.toContain('Ghost');
    });

    it('saves a person whose file name is not its id to that file, so each save builds on the last', async () => {
        const handFile = path.join(dataDir, 'people', 'hand-named.yaml');
        let v = (await request.get(`/api/people/${HAND_NAMED_ID}`).set('Cookie', aliceCookie)).body._version;
        expect(v).toBe(versionOfFile(handFile));

        for (const tag of ['first', 'second']) {
            const res = await request.put(`/api/people/${HAND_NAMED_ID}`).set('Cookie', aliceCookie)
                .set('If-Match', `"${v}"`).send({ tags: [tag] });
            expect(res.status).toBe(200);
            v = res.body._version;
            expect(v).toBe(versionOfFile(handFile));
        }
        expect(fs.existsSync(personFile(HAND_NAMED_ID))).toBe(false);
    });

    it('PUT person with If-Match conflicts when the file cannot be read, and writes nothing', async () => {
        const id = await createPerson('Unreadable');
        const v = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;
        const before = fs.readFileSync(personFile(id), 'utf8');
        const { graphEngine } = (server as AppInstance).appServices;
        const spy = vi.spyOn(graphEngine, 'getFilePathForPerson')
            .mockReturnValue(path.join(dataDir, 'nowhere', `${id}.yaml`));
        try {
            const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
                .set('If-Match', `"${v}"`).send({ scrapbook_md: 'stale write' });
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('CONFLICT');
            expect(res.body.current_version).toBeNull();
        } finally {
            spy.mockRestore();
        }
        expect(fs.readFileSync(personFile(id), 'utf8')).toBe(before);
    });

    it('409 bodies carry current_version', async () => {
        const id = await createPerson('CurrentVersion');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;
        const bob = await request.put(`/api/people/${id}`).set('Cookie', bobCookie)
            .set('If-Match', `"${v1}"`).send({ tags: ['bob'] });
        const res = await request.put(`/api/people/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v1}"`).send({ tags: ['alice'] });
        expect(res.status).toBe(409);
        expect(res.body.current_version).toBe(bob.body._version);
    });

    // ── Story PUT ────────────────────────────────────────────────────────────

    it('PUT story with a stale If-Match returns 409 with the current story', async () => {
        const id = await createStory('Shared story');
        const v1 = (await request.get(`/api/stories/${id}`).set('Cookie', aliceCookie)).body._version;

        const bob = await request.put(`/api/stories/${id}`).set('Cookie', bobCookie)
            .set('If-Match', `"${v1}"`).send({ content: 'Bob text' });
        expect(bob.status).toBe(200);
        expect(bob.body._version).toBe(versionOfFile(storyFile(id)));
        expect(bob.headers['x-previous-version']).toBe(`"${v1}"`);

        const res = await request.put(`/api/stories/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', `"${v1}"`).send({ content: 'Alice text' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('CONFLICT');
        expect(res.body.modified_by).toBe('bob');
        expect(res.body.modified_at).toBe(bob.body.metadata.modified_at);
        expect(res.body.current.content).toBe('Bob text');
        expect(res.body.current._version).toBe(bob.body._version);
        expect(fs.readFileSync(storyFile(id), 'utf8')).toContain('Bob text');
    });

    it('a story 409 carries current_version even when the frontmatter does not parse', async () => {
        const id = await createStory('Broken story');
        fs.writeFileSync(storyFile(id), '---\ntitle: [unclosed\n---\nBody\n');
        const res = await request.put(`/api/stories/${id}`).set('Cookie', aliceCookie)
            .set('If-Match', '"stale"').send({ content: 'Mine' });
        expect(res.status).toBe(409);
        expect(res.body.current).toBeUndefined();
        expect(res.body.current_version).toBe(versionOfFile(storyFile(id)));
    });

    it('concurrent story PUTs with the same If-Match: exactly one succeeds', async () => {
        const id = await createStory('Race story');
        const v1 = (await request.get(`/api/stories/${id}`).set('Cookie', aliceCookie)).body._version;
        const results = await Promise.all(['1', '2', '3'].map(c =>
            request.put(`/api/stories/${id}`).set('Cookie', aliceCookie)
                .set('If-Match', `"${v1}"`).send({ content: c })));
        expect(results.map(r => r.status).sort()).toEqual([200, 409, 409]);
    });

    // ── Other writers report versions ────────────────────────────────────────

    it('story media upload and delete report versions', async () => {
        const id = await createStory('Upload story');
        const v1 = (await request.get(`/api/stories/${id}`).set('Cookie', aliceCookie)).body._version;

        const upload = await request.put(`/api/stories/${id}/media`).set('Cookie', aliceCookie)
            .attach('file', PNG_1PX, 'pic.png');
        expect(upload.status).toBe(200);
        expect(upload.headers['x-previous-version']).toBe(`"${v1}"`);
        expect(upload.body._version).toBe(versionOfFile(storyFile(id)));
        expect(upload.headers.etag).toBe(`"${upload.body._version}"`);

        const del = await request.delete(`/api/stories/${id}/media/${upload.body.metadata.assets[0]}`)
            .set('Cookie', aliceCookie);
        expect(del.status).toBe(200);
        expect(del.headers['x-previous-version']).toBe(`"${upload.body._version}"`);
        expect(del.body._version).toBe(versionOfFile(storyFile(id)));
    });

    it('person media upload, link and unlink report versions', async () => {
        const id = await createPerson('Media');
        const v1 = (await request.get(`/api/people/${id}`).set('Cookie', aliceCookie)).body._version;

        const upload = await request.put(`/api/people/${id}/media`).set('Cookie', aliceCookie)
            .attach('file', PNG_1PX, 'face.png');
        expect(upload.status).toBe(200);
        expect(upload.headers['x-previous-version']).toBe(`"${v1}"`);
        const v2 = versionOfFile(personFile(id));
        expect(upload.headers.etag).toBe(`"${v2}"`);
        expect(upload.body._version).toBe(v2);

        const unlink = await request.delete(`/api/people/${id}/assets/link/${upload.body.filename}`)
            .set('Cookie', aliceCookie);
        expect(unlink.status).toBe(204);
        expect(unlink.headers['x-previous-version']).toBe(`"${v2}"`);
        const v3 = versionOfFile(personFile(id));
        expect(unlink.headers.etag).toBe(`"${v3}"`);

        const link = await request.post(`/api/people/${id}/assets/link`).set('Cookie', aliceCookie)
            .send({ filename: upload.body.filename });
        expect(link.status).toBe(200);
        expect(link.headers['x-previous-version']).toBe(`"${v3}"`);
        const v4 = versionOfFile(personFile(id));
        expect(link.headers.etag).toBe(`"${v4}"`);

        const del = await request.delete(`/api/people/${id}/media/${upload.body.filename}`)
            .set('Cookie', aliceCookie);
        expect(del.status).toBe(204);
        expect(del.headers['x-previous-version']).toBe(`"${v4}"`);
        expect(del.headers.etag).toBe(`"${versionOfFile(personFile(id))}"`);
    });
});
