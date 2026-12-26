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

    // ── Asset files: only admins delete them (review of #169) ──────────────

    const assetFile = (name: string) => path.join(dataDir, 'assets', name);
    const putAsset = (name: string) => {
        fs.mkdirSync(path.join(dataDir, 'assets'), { recursive: true });
        fs.writeFileSync(assetFile(name), 'image-bytes');
    };
    const storyWith = async (assets: string[], content = '') => {
        const res = await as('ed').post('/api/stories').send({ title: `Story ${assets.join(',')}`, content, assets });
        expect(res.status).toBe(201);
        return res.body.id as string;
    };
    const personWithEventAsset = async (asset: string) => {
        const res = await as('ed').post('/api/people').send({
            names: [{ first: 'Event', last: 'Owner', primary: true }], sex: 'U',
            events: [{ type: 'census', assets: [asset] }],
        });
        expect(res.status).toBe(201);
    };

    it('lets an editor remove story media without deleting the file', async () => {
        putAsset('ed-story-media.jpg');
        const id = await storyWith(['ed-story-media.jpg']);

        const res = await as('ed').delete(`/api/stories/${id}/media/ed-story-media.jpg`);
        expect(res.status).toBe(200);
        expect(res.body.metadata.assets).not.toContain('ed-story-media.jpg');
        expect(fs.existsSync(assetFile('ed-story-media.jpg'))).toBe(true);
    });

    it('refuses an editor permanent story media deletion', async () => {
        putAsset('ed-permanent.jpg');
        const id = await storyWith(['ed-permanent.jpg']);
        const res = await as('ed').delete(`/api/stories/${id}/media/ed-permanent.jpg?permanent=true`);
        expect(res.status).toBe(403);
        expect(fs.existsSync(assetFile('ed-permanent.jpg'))).toBe(true);
    });

    it('never deletes a file that is not in the story', async () => {
        putAsset('not-in-story.jpg');
        const id = await storyWith([]);
        for (const user of ['ed', 'legacy-admin']) {
            const res = await as(user).delete(`/api/stories/${id}/media/not-in-story.jpg?permanent=${user === 'legacy-admin'}`);
            expect(res.status).toBe(404);
        }
        expect(fs.existsSync(assetFile('not-in-story.jpg'))).toBe(true);
    });

    it('lets an admin delete story media permanently only when nothing else uses it', async () => {
        putAsset('admin-orphan.jpg');
        putAsset('admin-event-used.jpg');
        await personWithEventAsset('admin-event-used.jpg');
        const id = await storyWith(['admin-orphan.jpg', 'admin-event-used.jpg']);

        const orphan = await as('legacy-admin').delete(`/api/stories/${id}/media/admin-orphan.jpg?permanent=true`);
        expect(orphan.status).toBe(200);
        expect(orphan.body.metadata.assets).not.toContain('admin-orphan.jpg');
        expect(orphan.body.fileDeleted).toBe(true);
        expect(fs.existsSync(assetFile('admin-orphan.jpg'))).toBe(false);

        const used = await as('legacy-admin').delete(`/api/stories/${id}/media/admin-event-used.jpg?permanent=true`);
        expect(used.status).toBe(200);
        expect(used.body.metadata.assets).toEqual([]);
        expect(fs.existsSync(assetFile('admin-event-used.jpg'))).toBe(true);
    });

    it('keeps asset files when an editor deletes a story', async () => {
        putAsset('ed-deleted-story.jpg');
        const id = await storyWith(['ed-deleted-story.jpg']);
        await as('ed').delete(`/api/stories/${id}`).expect(204);
        await as('ed').get(`/api/stories/${id}`).expect(404);
        expect(fs.existsSync(assetFile('ed-deleted-story.jpg'))).toBe(true);
    });

    it('keeps event-linked asset files when an admin deletes a story', async () => {
        putAsset('census-1900.jpg');
        putAsset('story-only.jpg');
        await personWithEventAsset('census-1900.jpg');
        const id = await storyWith(['census-1900.jpg', 'story-only.jpg']);
        await as('legacy-admin').delete(`/api/stories/${id}`).expect(204);
        await as('legacy-admin').get(`/api/stories/${id}`).expect(404);
        expect(fs.existsSync(assetFile('census-1900.jpg'))).toBe(true);
        expect(fs.existsSync(assetFile('story-only.jpg'))).toBe(false);
    });

    const indexEntries = () => {
        const file = path.join(dataDir, '_meta', 'assets.yaml');
        return fs.existsSync(file) ? Object.keys((yaml.load(fs.readFileSync(file, 'utf8')) ?? {}) as object) : [];
    };
    const indexAsset = (name: string) => {
        const file = path.join(dataDir, '_meta', 'assets.yaml');
        const index = fs.existsSync(file) ? (yaml.load(fs.readFileSync(file, 'utf8')) ?? {}) as Record<string, unknown> : {};
        index[name] = { description: `about ${name}` };
        fs.writeFileSync(file, yaml.dump(index));
    };

    it('reports whether a permanent story media deletion deleted the file', async () => {
        putAsset('flag-orphan.jpg');
        putAsset('flag-used.jpg');
        await personWithEventAsset('flag-used.jpg');
        const id = await storyWith(['flag-orphan.jpg', 'flag-used.jpg']);

        const orphan = await as('legacy-admin').delete(`/api/stories/${id}/media/flag-orphan.jpg?permanent=true`);
        expect(orphan.body.fileDeleted).toBe(true);
        const used = await as('legacy-admin').delete(`/api/stories/${id}/media/flag-used.jpg?permanent=true`);
        expect(used.body.fileDeleted).toBe(false);
        expect(used.body.metadata.assets).toEqual([]);
    });

    it('removes the assets.yaml entry when story media is deleted permanently', async () => {
        putAsset('indexed-media.jpg');
        indexAsset('indexed-media.jpg');
        const id = await storyWith(['indexed-media.jpg']);
        await as('legacy-admin').delete(`/api/stories/${id}/media/indexed-media.jpg?permanent=true`).expect(200);
        expect(fs.existsSync(assetFile('indexed-media.jpg'))).toBe(false);
        expect(indexEntries()).not.toContain('indexed-media.jpg');
    });

    it('removes assets.yaml entries of files deleted with a story', async () => {
        putAsset('indexed-story.jpg');
        indexAsset('indexed-story.jpg');
        const id = await storyWith(['indexed-story.jpg']);
        await as('legacy-admin').delete(`/api/stories/${id}`).expect(204);
        expect(fs.existsSync(assetFile('indexed-story.jpg'))).toBe(false);
        expect(indexEntries()).not.toContain('indexed-story.jpg');
    });

    it("keeps a file another story's body shows inline", async () => {
        putAsset('inline-shared.jpg');
        const id = await storyWith(['inline-shared.jpg']);
        const other = await as('ed').post('/api/stories').send({ title: 'Inline user', content: 'See ![a photo](/assets/inline-shared.jpg) here.' });
        expect(other.status).toBe(201);

        await as('legacy-admin').delete(`/api/stories/${id}`).expect(204);
        expect(fs.existsSync(assetFile('inline-shared.jpg'))).toBe(true);
    });

    it('deletes a file the story itself shows inline', async () => {
        putAsset('inline-own.jpg');
        const id = await storyWith(['inline-own.jpg'], 'Before\n\n![own](/assets/inline-own.jpg)\n\nAfter');

        const res = await as('legacy-admin').delete(`/api/stories/${id}/media/inline-own.jpg?permanent=true`);
        expect(res.status).toBe(200);
        expect(res.body.fileDeleted).toBe(true);
        expect(fs.existsSync(assetFile('inline-own.jpg'))).toBe(false);
    });

    // An assets.yaml that cannot be read or written makes index cleanup fail
    const withBrokenIndex = async (fn: () => Promise<void>) => {
        const file = path.join(dataDir, '_meta', 'assets.yaml');
        const saved = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        fs.writeFileSync(file, '- not\n- a map\n');
        try {
            await fn();
        } finally {
            if (saved === null) fs.rmSync(file, { force: true });
            else fs.writeFileSync(file, saved);
        }
    };

    it('finishes deleting a story when the asset index cannot be updated', async () => {
        putAsset('broken-index-story.jpg');
        const created = await as('ed').post('/api/stories').send({ title: 'Quarrymoss', content: '', assets: ['broken-index-story.jpg'] }).expect(201);
        const id = created.body.id as string;
        await withBrokenIndex(async () => {
            await as('legacy-admin').delete(`/api/stories/${id}`).expect(204);
        });
        expect(fs.existsSync(assetFile('broken-index-story.jpg'))).toBe(false);
        // The graph and search drop the story too
        const search = await as('legacy-admin').get('/api/search?q=Quarrymoss').expect(200);
        expect(search.body.stories.map((s: { id: string }) => s.id)).not.toContain(id);
    });

    it('reports a deleted file as deleted when the asset index cannot be updated', async () => {
        putAsset('broken-index-media.jpg');
        const id = await storyWith(['broken-index-media.jpg']);
        await withBrokenIndex(async () => {
            const res = await as('legacy-admin').delete(`/api/stories/${id}/media/broken-index-media.jpg?permanent=true`);
            expect(res.status).toBe(200);
            expect(res.body.fileDeleted).toBe(true);
        });
        expect(fs.existsSync(assetFile('broken-index-media.jpg'))).toBe(false);
    });

    it("keeps a person's file that a story shows inline", async () => {
        putAsset('inline-person.jpg');
        const person = await as('ed').post('/api/people').send({
            names: [{ first: 'Photo', last: 'Owner', primary: true }], sex: 'U', assets: ['inline-person.jpg'],
        }).expect(201);
        const story = await storyWith([], 'Look: ![p](/assets/inline-person.jpg)');

        const res = await as('legacy-admin').delete(`/api/people/${person.body.id}/media/inline-person.jpg?permanent=true`);
        expect(res.status).toBe(200);
        expect(res.body.fileDeleted).toBe(false);
        expect(res.body.referencedBy.stories).toContain(story);
        expect(fs.existsSync(assetFile('inline-person.jpg'))).toBe(true);
    });

    it('refuses to delete from the asset library a file a story shows inline', async () => {
        putAsset('inline-library.jpg');
        const story = await storyWith([], 'Look: ![p](/assets/inline-library.jpg)');

        const res = await as('legacy-admin').delete('/api/assets/inline-library.jpg');
        expect(res.status).toBe(409);
        expect(res.body.referencedBy.stories).toContain(story);
        expect(fs.existsSync(assetFile('inline-library.jpg'))).toBe(true);

        await as('legacy-admin').delete('/api/assets/inline-library.jpg?force=true').expect(204);
        expect(fs.existsSync(assetFile('inline-library.jpg'))).toBe(false);
        const body = (await as('legacy-admin').get(`/api/stories/${story}`)).body.content as string;
        expect(body).not.toContain('/assets/inline-library.jpg');
    });

    it('clears the cookie on logout without a valid session', async () => {
        const ghost = jwt.sign({ username: 'ghost' }, JWT_SECRET, { expiresIn: '1h' });
        for (const res of [
            await request.post('/api/auth/logout').set('Cookie', `token=${ghost}`),
            await request.post('/api/auth/logout').set('Cookie', 'token=garbage'),
            await request.post('/api/auth/logout'),
        ]) {
            expect(res.status).toBe(200);
            expect(String(res.headers['set-cookie'])).toMatch(/^token=;/);
        }
    });

    it('rejects a token for a user who is not in auth.yaml', async () => {
        const token = jwt.sign({ username: 'ghost' }, JWT_SECRET, { expiresIn: '1h' });
        const res = await request.get('/api/people').set('Cookie', `token=${token}`);
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('INVALID_TOKEN');
    });

    it("a create_key never finds or deletes another user's story", async () => {
        const create_key = 'roles-key-0123456789';
        const mine = await as('ed').post('/api/stories').send({ title: 'Eds private', content: 'Secret', private: true, create_key }).expect(201);
        const theirs = await as('legacy-admin').post('/api/stories').send({ title: 'Admins', content: 'Other', create_key }).expect(201);
        expect(theirs.body.id).not.toBe(mine.body.id);
        expect(theirs.body.content).toBe('Other');
        await as('legacy-admin').delete(`/api/stories/created/${create_key}`).expect(204);
        await as('ed').get(`/api/stories/${theirs.body.id}`).expect(404);
        await as('ed').get(`/api/stories/${mine.body.id}`).expect(200);
        await as('vic').delete(`/api/stories/created/${create_key}`).expect(403);
        expect((await as('ed').post('/api/stories').send({ title: 'x', create_key }).expect(200)).body.id).toBe(mine.body.id);
        await as('ed').delete(`/api/stories/created/${create_key}`).expect(204);
        await as('ed').get(`/api/stories/${mine.body.id}`).expect(404);
    });
});
