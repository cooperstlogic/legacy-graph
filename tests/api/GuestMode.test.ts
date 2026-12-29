// Private people and guest mode (SPECIFICATION.md §6.14, Phase 5.6).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';

const PASSWORD = 'guest-mode-test-password';
const NOW = '2024-01-01T00:00:00.000Z';
const ANNA = 'N_anna-public-1900-x-aaaaaaaa';
const BOB = 'N_bob-private-1901-x-bbbbbbbb';
const CARL = 'N_carl-public-1870-x-cccccccc';
const DAVE = 'N_dave-public-1930-x-dddddddd';
/** Bob's id as the Milkdown editor saves it: `_` escaped as `\_`. */
const BOB_ESCAPED = BOB.replace('_', '\\_');
const PRIVATE = 'N_private';

function person(id: string, first: string, extra: Record<string, unknown> = {}) {
    return {
        version: '5.1', id, created: NOW, last_modified: NOW,
        names: [{ first, last: 'Guestly', primary: true }], sex: 'U', tags: [],
        relationships: { parents: [] }, events: [], assets: [], scrapbook_md: '',
        ...extra,
    };
}

describe('Guest mode and private people', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const cookie: Record<'admin' | 'editor' | 'viewer', string> = { admin: '', editor: '', viewer: '' };
    const authPath = () => path.join(dataDir, '_meta', 'auth.yaml');

    const setGuestAccess = async (enabled: boolean) => {
        await request.put('/api/auth/guest-access').set('Cookie', cookie.admin).send({ enabled }).expect(200);
    };

    beforeAll(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guest-mode-test-'));
        for (const dir of ['people', 'stories', 'assets', '_meta']) fs.mkdirSync(path.join(dataDir, dir));
        const people = [
            person(ANNA, 'Anna', {
                events: [
                    { id: 'm1', type: 'marriage', date: '1925', sort_date: '1925-01-01', partner_id: BOB },
                    { id: 'b-anna', type: 'birth', date: '1900', sort_date: '1900-01-01', location: { name: 'Oslo', lat: 59.9, lng: 10.7 } },
                ],
                assets: ['anna.jpg', 'shared.jpg'],
                scrapbook_md: `Married @N_bob-private-1901-x-bbbbbbbb and visited [[N_carl-public-1870-x-cccccccc]]. Also @${BOB_ESCAPED} and [[${BOB_ESCAPED}]].`,
                _gedcom: { NOTE: 'Bob Guestly secret' },
            }),
            person(BOB, 'Bob', {
                private: true,
                relationships: { parents: [{ id: CARL, type: 'biological' }] },
                events: [
                    { id: 'm2', type: 'marriage', date: '1925', sort_date: '1925-01-01', partner_id: ANNA },
                    { id: 'b-bob', type: 'birth', date: '1901', sort_date: '1901-01-01', location: { name: 'Bergen', lat: 60.4, lng: 5.3 }, assets: ['bob-birth.jpg'] },
                ],
                assets: ['bob.jpg', 'shared.jpg'],
            }),
            person(CARL, 'Carl'),
            // Reachable from Carl only through Bob, who is private
            person(DAVE, 'Dave', {
                relationships: { parents: [{ id: BOB, type: 'biological' }] },
                events: [{ id: 'b-dave', type: 'birth', date: '1930', sort_date: '1930-01-01', location: { name: 'Paris', lat: 48.9, lng: 2.3 } }],
            }),
        ];
        for (const p of people) fs.writeFileSync(path.join(dataDir, 'people', `${p.id}.yaml`), yaml.dump(p));
        for (const file of ['anna.jpg', 'bob.jpg', 'bob-birth.jpg', 'shared.jpg', 'secret.jpg']) {
            fs.writeFileSync(path.join(dataDir, 'assets', file), `fake ${file}`);
        }
        fs.writeFileSync(path.join(dataDir, 'stories', 'family.md'),
            `---\ntitle: Family\npeople:\n  - ${BOB}\n  - ${ANNA}\n---\nAnna met @${BOB} and [[${BOB}]] in Oslo with @${ANNA}.\n`);
        // As the Milkdown editor saves mentions: `\_` for `_`, `&#x20;` for a space
        fs.writeFileSync(path.join(dataDir, 'stories', 'escaped.md'),
            `---\ntitle: Escaped\n---\nDina met @${BOB_ESCAPED} and [[${BOB_ESCAPED}]]&#x20;and \\[\\[${BOB_ESCAPED}\\]\\] there.\n`);
        fs.writeFileSync(path.join(dataDir, 'stories', 'secret.md'),
            `---\ntitle: Secret\nprivate: true\nassets:\n  - secret.jpg\n---\nA secret about @${ANNA}.\n`);

        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(authPath(), yaml.dump({
            jwt_secret: 'guest-mode-test-jwt-secret-at-least-32-characters',
            users: [
                { username: 'ada', password_hash: hash, role: 'admin' },
                { username: 'ed', password_hash: hash, role: 'editor' },
                { username: 'vi', password_hash: hash, role: 'viewer' },
            ],
        }));

        server = await createServer({ logger: false, dataDir });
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

    describe('with guest access off (the default)', () => {
        it('keeps requiring a login', async () => {
            await request.get('/api/people').expect(401);
            await request.get('/assets/anna.jpg').expect(401);
            const session = await request.get('/api/auth/session').expect(200);
            expect(session.body).toMatchObject({ authEnabled: true, username: null, guestAccess: false });
        });
    });

    describe('turning guest access on', () => {
        it('is admin only and saved in auth.yaml', async () => {
            await request.put('/api/auth/guest-access').set('Cookie', cookie.editor).send({ enabled: true }).expect(403);
            await request.put('/api/auth/guest-access').send({ enabled: true }).expect(401);
            await request.put('/api/auth/guest-access').set('Cookie', cookie.admin).send({ enabled: 'yes' }).expect(400);
            await setGuestAccess(true);
            expect((yaml.load(fs.readFileSync(authPath(), 'utf-8')) as { guest_access?: boolean }).guest_access).toBe(true);
            const session = await request.get('/api/auth/session').expect(200);
            expect(session.body).toMatchObject({ username: null, guestAccess: true });
        });
    });

    describe('as a guest', () => {
        beforeAll(async () => setGuestAccess(true));

        it('lists only public people', async () => {
            const res = await request.get('/api/people').expect(200);
            expect(res.body.people.map((p: { id: string }) => p.id).sort()).toEqual([ANNA, CARL, DAVE].sort());
            expect(res.body.totalCount).toBe(3);
        });

        it('answers a private person as not found', async () => {
            const missing = await request.get('/api/people/N_nobody-x').expect(404);
            const hidden = await request.get(`/api/people/${BOB}`).expect(404);
            expect(hidden.body).toEqual(missing.body);
        });

        it('shows references to private people as the placeholder', async () => {
            const anna = (await request.get(`/api/people/${ANNA}`).expect(200)).body;
            expect(anna.events.find((e: { id: string }) => e.id === 'm1').partner_id).toBe(PRIVATE);
            expect(anna._computed.currentSpouse.id).toBe(PRIVATE);
            expect(anna._computed.allSpouses.map((s: { id: string }) => s.id)).toEqual([PRIVATE]);
            expect(anna.scrapbook_md).toBe(`Married @${PRIVATE} and visited [[${CARL}]]. Also @${PRIVATE} and [[${PRIVATE}]].`);
            expect(anna._gedcom).toBeUndefined();
            expect(JSON.stringify(anna)).not.toContain(BOB);
            expect(JSON.stringify(anna.timeline)).not.toContain('secret');

            const carl = (await request.get(`/api/people/${CARL}`).expect(200)).body;
            expect(carl._computed.children).toEqual([PRIVATE]);
        });

        it('hides files linked to a private person or story', async () => {
            const anna = (await request.get(`/api/people/${ANNA}`).expect(200)).body;
            expect(anna.assets).toEqual(['anna.jpg']);

            const assets = (await request.get('/api/assets').expect(200)).body.assets as Array<{ filename: string }>;
            expect(assets.map(a => a.filename).sort()).toEqual(['anna.jpg']);
            expect(JSON.stringify(assets)).not.toContain(BOB);

            await request.get('/assets/anna.jpg').expect(200);
            for (const file of ['bob.jpg', 'bob-birth.jpg', 'shared.jpg', 'secret.jpg']) {
                await request.get(`/assets/${file}`).expect(404);
            }
        });

        it('leaves private people out of search, the graph, the map and the stats', async () => {
            const search = (await request.get('/api/search?q=Guestly').expect(200)).body;
            expect(search.people.map((p: { id: string }) => p.id).sort()).toEqual([ANNA, CARL, DAVE].sort());

            const graph = (await request.get('/api/graph').expect(200)).body;
            expect(graph.nodes.map((n: { id: string }) => n.id).sort()).toEqual([ANNA, CARL, DAVE].sort());
            expect(JSON.stringify(graph.edges)).not.toContain(BOB);

            const map = (await request.get('/api/map/events').expect(200)).body;
            expect(map.events.map((e: { person_id: string }) => e.person_id).sort()).toEqual([ANNA, DAVE].sort());
            await request.get(`/api/map/events?person=${BOB}`).expect(404);
            await request.get(`/api/map/events?lineage=${BOB}`).expect(404);

            const stats = (await request.get('/api/stats').expect(200)).body;
            expect(stats).toMatchObject({ totalPeople: 3, totalFamilies: 0 });
        });

        it('keeps what a marriage with a private person says from guests, wherever it could show', async () => {
            const { events: original } = (await request.get(`/api/people/${ANNA}`).set('Cookie', cookie.admin).expect(200)).body;
            const save = (events: object[]) => request.put(`/api/people/${ANNA}`).set('Cookie', cookie.admin).send({ events }).expect(200);
            await save(original.map((e: { id: string }) => (e.id === 'm1'
                ? { ...e, description: 'Eloped', site_name: 'Registry', location: { name: 'Tromso', lat: 69.6, lng: 18.9 } }
                : { ...e, description: 'At home' })));
            try {
                const body = (await request.get(`/api/people/${ANNA}`).expect(200)).body;
                for (const events of [body.events, body.timeline.flatMap((t: { data?: { id?: string } }) => (t.data?.id ? [t.data] : []))]) {
                    const text = JSON.stringify(events);
                    for (const hidden of ['Eloped', 'Registry', 'Tromso']) expect(text).not.toContain(hidden);
                    expect(events.find((e: { id: string }) => e.id === 'm1')).toMatchObject({ type: 'marriage', date: '1925', partner_id: PRIVATE });
                    expect(text).toContain('At home');
                }
                expect(JSON.stringify((await request.get('/api/map/events').expect(200)).body)).not.toContain('Tromso');
                for (const q of ['Tromso', 'Registry']) {
                    const found = (await request.get(`/api/search?q=${q}`).expect(200)).body;
                    expect([found.people, found.places], q).toEqual([[], []]);
                }
                // Nor through the stories that mention her
                const stories = async (q: string, as?: string) => {
                    const get = request.get(`/api/stories?q=${q}`);
                    return (await (as ? get.set('Cookie', as) : get).expect(200)).body.stories.map((s: { id: string }) => s.id);
                };
                expect(await stories('Tromso')).toEqual([]);
                expect(await stories('Oslo')).toContain('family');
                expect(await stories('Tromso', cookie.viewer)).toContain('family');
                const oslo = (await request.get('/api/search?q=Oslo').expect(200)).body;
                expect(oslo.people.map((p: { id: string }) => p.id)).toEqual([ANNA]);
                expect(oslo.places).toEqual([{ location: 'Oslo', count: 1 }]);
                // Signed in, all of it is there
                const signedIn = (await request.get('/api/search?q=Tromso').set('Cookie', cookie.viewer).expect(200)).body;
                expect(signedIn.people.map((p: { id: string }) => p.id).sort()).toEqual([ANNA, BOB].sort());
                expect(signedIn.places).toEqual([{ location: 'Tromso', count: 2 }]);
            } finally {
                await save(original);
            }
        });

        it('still keeps it from them once the private person is deleted', async () => {
            const { events: original } = (await request.get(`/api/people/${ANNA}`).set('Cookie', cookie.admin).expect(200)).body;
            const save = (events: object[]) => request.put(`/api/people/${ANNA}`).set('Cookie', cookie.admin).send({ events }).expect(200);
            fs.writeFileSync(path.join(dataDir, 'assets', 'vows.jpg'), 'fake vows.jpg');
            const eve = (await request.post('/api/people').set('Cookie', cookie.admin).send({
                names: [{ first: 'Eve', last: 'Guestly' }], sex: 'U',
            }).expect(201)).body.id;
            await request.put(`/api/people/${eve}`).set('Cookie', cookie.admin).send({ private: true }).expect(200);
            await request.put(`/api/people/${eve}`).set('Cookie', cookie.admin).send({
                assets: ['vows.jpg'],
                events: [{ id: 'eve', type: 'marriage', partner_id: ANNA, date: '1940', sort_date: '1940-01-01', description: 'Eloped', assets: ['vows.jpg'], location: { name: 'Tromso', lat: 69.6, lng: 18.9 } }],
            }).expect(200);
            try {
                await request.delete(`/api/people/${eve}`).set('Cookie', cookie.admin).expect(200);
                const signedIn = (await request.get(`/api/people/${ANNA}`).set('Cookie', cookie.admin).expect(200)).body;
                expect(JSON.stringify(signedIn.events)).toContain('Eloped');
                const text = JSON.stringify((await request.get(`/api/people/${ANNA}`).expect(200)).body);
                for (const hidden of ['Eloped', 'Tromso', 'vows.jpg', eve]) expect(text).not.toContain(hidden);
                expect(JSON.stringify((await request.get('/api/map/events').expect(200)).body)).not.toContain('Tromso');
                const found = (await request.get('/api/search?q=Tromso').expect(200)).body;
                expect([found.people, found.places]).toEqual([[], []]);
                expect((await request.get('/api/stories?q=Tromso').expect(200)).body.stories).toEqual([]);
                expect(JSON.stringify((await request.get('/api/assets').expect(200)).body)).not.toContain('vows.jpg');
                await request.get('/assets/vows.jpg').expect(404);
            } finally {
                await save(original);
            }
        });

        it('does not walk a lineage through a private person', async () => {
            const guest = (await request.get(`/api/map/events?lineage=${CARL}`).expect(200)).body;
            expect(guest.events).toEqual([]);
            const fromDave = (await request.get(`/api/map/events?lineage=${DAVE}`).expect(200)).body;
            expect(fromDave.events.map((e: { person_id: string }) => e.person_id)).toEqual([DAVE]);

            const signedIn = (await request.get(`/api/map/events?lineage=${CARL}`).set('Cookie', cookie.viewer).expect(200)).body;
            expect(signedIn.events.map((e: { person_id: string }) => e.person_id).sort()).toEqual([ANNA, BOB, DAVE].sort());
        });

        it('cannot find public records through a private person\'s id', async () => {
            for (const q of ['1901', 'bob', 'bbbbbbbb']) {
                const res = (await request.get(`/api/search?q=${q}`).expect(200)).body;
                expect(res.people, q).toEqual([]);
                expect(res.stories, q).toEqual([]);
            }
            // Signed in, people are still found by name
            const signedIn = (await request.get('/api/search?q=bob').set('Cookie', cookie.viewer).expect(200)).body;
            expect(signedIn.people.map((p: { id: string }) => p.id)).toEqual([BOB]);
        });

        it('hides the size of the tree from the public status', async () => {
            const status = (await request.get('/api/system/status').expect(200)).body;
            expect(status).not.toHaveProperty('nodeCount');
            expect(status).not.toHaveProperty('edgeCount');
            expect(status.hydrationState).toBe('ready');
            const stream = await request.get('/api/system/hydration/stream').expect(200);
            expect(stream.text).toContain('event: complete');
            expect(stream.text).not.toContain('nodeCount');

            const signedIn = (await request.get('/api/system/status').set('Cookie', cookie.viewer).expect(200)).body;
            expect(signedIn.nodeCount).toBeGreaterThan(0);
            const signedInStream = await request.get('/api/system/hydration/stream').set('Cookie', cookie.viewer).expect(200);
            expect(signedInStream.text).toContain('nodeCount');
        });

        it('lets no shared cache keep a family file', async () => {
            const res = await request.get('/assets/anna.jpg').expect(200);
            expect(res.headers['cache-control']).toMatch(/\bprivate\b/);
            expect(res.headers['cache-control']).not.toMatch(/\bpublic\b/);
        });

        it('sees a file hidden as soon as its person turns private', async () => {
            await request.get('/assets/anna.jpg').expect(200);
            const anna = await request.get(`/api/people/${ANNA}`).set('Cookie', cookie.editor).expect(200);
            const res = await request.put(`/api/people/${ANNA}`).set('Cookie', cookie.editor)
                .set('If-Match', anna.headers.etag).send({ private: true }).expect(200);
            await request.get('/assets/anna.jpg').expect(404);
            await request.put(`/api/people/${ANNA}`).set('Cookie', cookie.editor)
                .set('If-Match', res.headers.etag).send({ private: false }).expect(200);
            await request.get('/assets/anna.jpg').expect(200);
        });

        it('hides private stories and private mentions in public ones', async () => {
            const list = (await request.get('/api/stories').expect(200)).body;
            const items = (list.stories ?? list) as Array<{ id: string; people: string[]; excerpt: string }>;
            expect(items.map(s => s.id).sort()).toEqual(['escaped', 'family']);
            const family = items.find(s => s.id === 'family')!;
            expect(family.people).toEqual([ANNA]);
            expect(family.excerpt).toContain('Private Individual');
            expect(family.excerpt).not.toContain('Bob');

            const story = (await request.get('/api/stories/family').expect(200)).body;
            expect(story.content).toBe(`Anna met @${PRIVATE} and [[${PRIVATE}]] in Oslo with @${ANNA}.`);
            expect(story.mentions).toEqual([ANNA]);
            expect(story.metadata.people).toEqual([ANNA]);

            await request.get('/api/stories/secret').expect(404);

            const search = (await request.get('/api/search?q=secret').expect(200)).body;
            expect(search.stories).toEqual([]);
        });

        it('hides private people mentioned as the editor saves them (escaped)', async () => {
            const list = (await request.get('/api/stories').expect(200)).body;
            const escaped = ((list.stories ?? list) as Array<{ id: string; people: string[]; excerpt: string }>)
                .find(s => s.id === 'escaped')!;
            expect(escaped.people).toEqual([]);
            expect(escaped.excerpt).toBe('Dina met Private Individual and Private Individual and Private Individual there.');

            const story = (await request.get('/api/stories/escaped').expect(200)).body;
            expect(story.content.toLowerCase()).not.toContain('bob');
            expect(story.content).toContain(`@${PRIVATE}`);
            expect(story.content).toContain(`[[${PRIVATE}]]`);
            expect(story.mentions).toEqual([]);

            const anna = (await request.get(`/api/people/${ANNA}`).expect(200)).body;
            expect(anna.scrapbook_md.toLowerCase()).not.toContain('bob');
        });

        it('cannot reach anything but the guest routes', async () => {
            for (const url of ['/api/system/git-log', '/api/system/git-status', `/api/people/${ANNA}/history`,
                '/api/users', '/api/system/snapshots', '/api/places/search?q=Oslo']) {
                await request.get(url).expect(401);
            }
            await request.post('/api/people').send({ names: [{ first: 'X', last: 'Y' }], sex: 'U' }).expect(401);
            await request.put(`/api/people/${ANNA}`).send({ tags: ['x'] }).expect(401);
        });

        it('is refused with an invalid session cookie instead of falling back to guest', async () => {
            await request.get('/api/people').set('Cookie', 'token=not-a-jwt').expect(401);
        });

        it('says when the session cookie is no longer valid, so the client can ask to sign in', async () => {
            const stale = (await request.get('/api/auth/session').set('Cookie', 'token=not-a-jwt').expect(200)).body;
            expect(stale).toMatchObject({ username: null, guestAccess: true, sessionExpired: true });
            const guest = (await request.get('/api/auth/session').expect(200)).body;
            expect(guest).toMatchObject({ username: null, guestAccess: true, sessionExpired: false });
            const signedIn = (await request.get('/api/auth/session').set('Cookie', cookie.viewer).expect(200)).body;
            expect(signedIn).toMatchObject({ username: 'vi', sessionExpired: false });
        });
    });

    describe('signed in', () => {
        it('sees private people and their links', async () => {
            const list = (await request.get('/api/people').set('Cookie', cookie.viewer).expect(200)).body;
            expect(list.totalCount).toBe(4);
            const bob = (await request.get(`/api/people/${BOB}`).set('Cookie', cookie.viewer).expect(200)).body;
            expect(bob.private).toBe(true);
            const anna = (await request.get(`/api/people/${ANNA}`).set('Cookie', cookie.viewer).expect(200)).body;
            expect(anna._computed.currentSpouse.id).toBe(BOB);
            await request.get('/assets/bob.jpg').set('Cookie', cookie.viewer).expect(200);
        });

        it('lets an editor mark a person private and back', async () => {
            const carl = await request.get(`/api/people/${CARL}`).set('Cookie', cookie.editor).expect(200);
            const res = await request.put(`/api/people/${CARL}`).set('Cookie', cookie.editor)
                .set('If-Match', carl.headers.etag).send({ private: true }).expect(200);
            expect(res.body.private).toBe(true);
            expect(yaml.load(fs.readFileSync(path.join(dataDir, 'people', `${CARL}.yaml`), 'utf-8'))).toMatchObject({ private: true });
            await request.get(`/api/people/${CARL}`).expect(404);

            await request.put(`/api/people/${CARL}`).set('Cookie', cookie.editor)
                .set('If-Match', res.headers.etag).send({ private: false }).expect(200);
            await request.get(`/api/people/${CARL}`).expect(200);
        });
    });
});
