// Roles (SPECIFICATION.md §7.3): admin / editor / viewer, enforced per matched route.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import gitLib from 'isomorphic-git';
import * as fs from 'fs';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import jwt from 'jsonwebtoken';
import { createServer } from '../../src/server';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const PASSWORD = 'role-test-password';
const JWT_SECRET = 'roles-test-jwt-secret-that-is-at-least-32-chars';
const PERSON = 'N_test-import-2000-fixture';
const MINIMAL_GEDCOM = '0 HEAD\n1 GEDC\n2 VERS 5.5.1\n0 @I1@ INDI\n1 NAME Role /Tester/\n0 TRLR\n';

describe('Roles', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const cookies: Record<string, string> = {};

    beforeAll(async () => {
        dataDir = createFixtureDataDir('roles-test');
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await gitLib.init({ fs, dir: dataDir });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump({
            jwt_secret: JWT_SECRET,
            session_expiry: '1h',
            users: [
                { username: 'legacy-admin', password_hash: hash }, // no role: admin
                { username: 'ed', password_hash: hash, role: 'editor' },
                { username: 'vic', password_hash: hash, role: 'viewer' },
            ],
        }));
        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);
        for (const username of ['legacy-admin', 'ed', 'vic']) {
            const res = await request.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
            cookies[username] = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        }
    });

    afterAll(async () => {
        await server.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    const as = (user: string) => ({
        get: (url: string) => request.get(url).set('Cookie', cookies[user]),
        post: (url: string) => request.post(url).set('Cookie', cookies[user]),
        put: (url: string) => request.put(url).set('Cookie', cookies[user]),
        delete: (url: string) => request.delete(url).set('Cookie', cookies[user]),
    });

    it('reports the role in the session', async () => {
        expect((await as('legacy-admin').get('/api/auth/session')).body).toMatchObject({ username: 'legacy-admin', role: 'admin' });
        expect((await as('ed').get('/api/auth/session')).body).toMatchObject({ username: 'ed', role: 'editor' });
        expect((await as('vic').get('/api/auth/session')).body).toMatchObject({ username: 'vic', role: 'viewer' });
        expect((await request.get('/api/auth/session')).body).toMatchObject({ username: null, role: null });
    });

    it('lets a viewer read', async () => {
        await as('vic').get('/api/people').expect(200);
        await as('vic').get(`/api/people/${PERSON}`).expect(200);
        const resolve = await as('vic').post('/api/places/resolve').send({ name: 'Nowhere' });
        expect(resolve.status).not.toBe(403);
    });

    it('refuses every write by a viewer with 403 FORBIDDEN', async () => {
        const writes = [
            as('vic').post('/api/people').send({ names: [{ first: 'V', last: 'X', primary: true }], sex: 'U' }),
            as('vic').put(`/api/people/${PERSON}`).send({ tags: ['x'] }),
            as('vic').delete(`/api/people/${PERSON}/media/x.jpg`),
            as('vic').post('/api/stories').send({ title: 'Nope', content: '' }),
            as('vic').post('/api/import/gedcom').send({ gedcom: MINIMAL_GEDCOM, mode: 'additive' }),
            as('vic').post('/api/geocoding/batch/start').send({}),
            as('vic').post('/api/system/snapshot').send({ name: 'nope' }),
        ];
        for (const res of await Promise.all(writes)) {
            expect(res.status).toBe(403);
            expect(res.body.code).toBe('FORBIDDEN');
        }
        const person = (await as('vic').get(`/api/people/${PERSON}`)).body;
        expect(person.tags ?? []).not.toContain('x');
    });

    it('lets a viewer sign out', async () => {
        await request.post('/api/auth/logout').set('Cookie', cookies.vic).expect(200);
    });

    it('lets an editor edit but not use admin-only routes', async () => {
        const created = await as('ed').post('/api/people').send({ names: [{ first: 'Ed', last: 'Made', primary: true }], sex: 'U' });
        expect(created.status).toBe(201);

        const adminOnly = [
            as('ed').delete(`/api/people/${created.body.id}`),
            as('ed').post('/api/system/rebuild'),
            as('ed').delete('/api/assets/anything.jpg'),
            as('ed').delete('/api/assets/anything.jpg?force=true'),
            as('ed').delete(`/api/people/${PERSON}/media/x.jpg?permanent=true`),
            as('ed').post('/api/import/gedcom').send({ gedcom: MINIMAL_GEDCOM, mode: 'replace' }),
            as('ed').post('/api/import/gedcom').send({ gedcom: MINIMAL_GEDCOM }), // replace is the default
        ];
        for (const res of await Promise.all(adminOnly)) {
            expect(res.status).toBe(403);
            expect(res.body.code).toBe('FORBIDDEN');
        }
        expect(fs.existsSync(path.join(dataDir, 'people', `${PERSON}.yaml`))).toBe(true);

        // Unlinking (not deleting) media is an ordinary edit: 404 here, not 403
        expect((await as('ed').delete(`/api/people/${PERSON}/media/x.jpg`)).status).toBe(404);
    });

    it('lets an editor import GEDCOM additively, as multipart too', async () => {
        const res = await as('ed').post('/api/import/gedcom')
            .field('mode', 'additive')
            .attach('file', Buffer.from(MINIMAL_GEDCOM), 'add.ged');
        expect(res.status).toBe(200);

        const replace = await as('ed').post('/api/import/gedcom')
            .field('mode', 'replace')
            .attach('file', Buffer.from(MINIMAL_GEDCOM), 'replace.ged');
        expect(replace.status).toBe(403);
    });

    it('treats a user without a role as an admin', async () => {
        const created = await as('ed').post('/api/people').send({ names: [{ first: 'To', last: 'Delete', primary: true }], sex: 'U' }).expect(201);
        const res = await as('legacy-admin').delete(`/api/people/${created.body.id}`);
        expect(res.status).toBe(200);
    });

    it('rejects a token for a user who is not in auth.yaml', async () => {
        const token = jwt.sign({ username: 'ghost' }, JWT_SECRET, { expiresIn: '1h' });
        const res = await request.get('/api/people').set('Cookie', `token=${token}`);
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('INVALID_TOKEN');
    });
});
