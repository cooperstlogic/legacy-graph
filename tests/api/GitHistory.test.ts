// Git history & recovery API (SPECIFICATION.md §7.2, Phase 5.8).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import git from 'isomorphic-git';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';
import type { AppInstance } from '../../src/api/types';

const PASSWORD = 'git-history-test-password';

async function startServer(dataDir: string, options: { initRepo?: boolean } = {}) {
    const server = await createServer({ logger: false, dataDir, ...options });
    await server.listen({ port: 0 });
    const address = server.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 3000;
    return { server, request: supertest(`http://localhost:${port}`) };
}

describe('Git history API', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const cookie: Record<'admin' | 'editor' | 'viewer', string> = { admin: '', editor: '', viewer: '' };

    const commitNow = (message?: string, who: keyof typeof cookie = 'editor') =>
        request.post('/api/system/commit').set('Cookie', cookie[who]).send(message === undefined ? {} : { message });
    const log = async (query = '') =>
        (await request.get(`/api/system/git-log${query}`).set('Cookie', cookie.viewer).expect(200)).body;
    const createPerson = async (first: string, last: string, year?: string) => {
        const res = await request.post('/api/people').set('Cookie', cookie.editor).send({
            names: [{ first, last, primary: true }],
            sex: 'F',
            events: year ? [{ id: `b-${first}`, type: 'birth', date: year, sort_date: `${year}-01-01` }] : [],
        }).expect(201);
        return res.body.id as string;
    };
    const rename = (id: string, first: string, who: keyof typeof cookie = 'editor') =>
        request.put(`/api/people/${id}`).set('Cookie', cookie[who])
            .send({ names: [{ first, last: 'Restore', primary: true }] }).expect(200);
    const waitUntilReady = async () => {
        for (let i = 0; i < 200; i++) {
            const res = await request.get('/api/system/status');
            if (res.body.hydrationState === 'ready') return;
            await new Promise(r => setTimeout(r, 25));
        }
        throw new Error('hydration did not finish');
    };

    beforeAll(async () => {
        dataDir = createFixtureDataDir('git-history-test');
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await git.init({ fs, dir: dataDir });
        await git.setConfig({ fs, dir: dataDir, path: 'user.name', value: 'Server' });
        await git.setConfig({ fs, dir: dataDir, path: 'user.email', value: 'server@test' });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump({
            jwt_secret: 'git-history-test-jwt-secret-at-least-32-chars',
            users: [
                { username: 'ada', password_hash: hash, role: 'admin' },
                { username: 'ed', password_hash: hash, role: 'editor', email: 'ed@example.com' },
                { username: 'vi', password_hash: hash, role: 'viewer' },
            ],
        }));
        fs.appendFileSync(path.join(dataDir, '.gitignore'), '_meta/auth.yaml\n');
        await git.add({ fs, dir: dataDir, filepath: '.' });
        await git.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'Server', email: 'server@test' } });

        ({ server, request } = await startServer(dataDir));
        for (const [role, username] of [['admin', 'ada'], ['editor', 'ed'], ['viewer', 'vi']] as const) {
            const res = await request.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
            cookie[role] = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        }
        await waitUntilReady();
    });

    afterAll(async () => {
        await server?.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    describe('GET /api/system/git-status', () => {
        it('reports a clean repository', async () => {
            const res = await request.get('/api/system/git-status').set('Cookie', cookie.viewer).expect(200);
            expect(res.body).toMatchObject({ branch: 'master', dirty: false, pendingFiles: [], hasPending: false });
            expect(res.body.lastCommit).toMatchObject({ message: 'Initial', author: 'Server' });
            expect(res.body.lastCommit.fullHash).toMatch(/^[0-9a-f]{40}$/);
            expect(res.body.lastCommit.hash).toBe(res.body.lastCommit.fullHash.slice(0, 7));
            expect(res.body.lastCommit.timestamp).toBeGreaterThan(Date.now() - 60_000);
        });

        it('lists pending writes until they are committed', async () => {
            await createPerson('Pending', 'Person');
            const res = await request.get('/api/system/git-status').set('Cookie', cookie.viewer).expect(200);
            expect(res.body).toMatchObject({ dirty: true, hasPending: true, pendingFiles: ['Pending Person'] });
            await commitNow().expect(200);
            const after = await request.get('/api/system/git-status').set('Cookie', cookie.viewer).expect(200);
            expect(after.body).toMatchObject({ dirty: false, hasPending: false, pendingFiles: [] });
        });
    });

    describe('POST /api/system/commit', () => {
        it('commits pending writes with a custom message, as the signed-in user', async () => {
            await createPerson('Custom', 'Message');
            const res = await commitNow('Before the reunion').expect(200);
            expect(res.body.committed).toBe(true);
            expect(res.body.hash).toMatch(/^[0-9a-f]{40}$/);
            expect(typeof res.body.timestamp).toBe('number');
            const { commits } = await log('?limit=1');
            expect(commits[0]).toMatchObject({ fullHash: res.body.hash, message: 'Before the reunion', author: 'ed' });
        });

        it('is a no-op when nothing is pending', async () => {
            const before = (await log()).totalCount;
            const res = await commitNow().expect(200);
            expect(res.body).toEqual({ committed: false, hash: null, timestamp: null });
            expect((await log()).totalCount).toBe(before);
        });

        it('rejects a message that is not a string', async () => {
            await request.post('/api/system/commit').set('Cookie', cookie.editor).send({ message: 42 }).expect(400);
        });

        it('is refused to viewers', async () => {
            await commitNow(undefined, 'viewer').expect(403);
        });
    });

    describe('semantic commit messages from API writes', () => {
        it('names the operation each request performed', async () => {
            const id = await createPerson('Johann', 'Bach', '1685');
            await commitNow();
            await request.put(`/api/people/${id}`).set('Cookie', cookie.editor)
                .send({ tags: ['composer'], relationships: { parents: [] } }).expect(200);
            await commitNow();
            await request.put(`/api/people/${id}/media`).set('Cookie', cookie.editor)
                .attach('file', Buffer.from('fake-jpg'), { filename: 'portrait.jpg', contentType: 'image/jpeg' }).expect(200);
            await commitNow();
            await request.delete(`/api/people/${id}/media/portrait.jpg`).set('Cookie', cookie.editor).expect(204);
            await commitNow();
            const story = await request.post('/api/stories').set('Cookie', cookie.editor)
                .send({ title: 'The Voyage', content: 'Across the sea' }).expect(201);
            await commitNow();
            await request.put(`/api/stories/${story.body.id}`).set('Cookie', cookie.editor)
                .send({ content: 'Across the wide sea' }).expect(200);
            await commitNow();
            await request.delete(`/api/stories/${story.body.id}`).set('Cookie', cookie.editor).expect(204);
            await commitNow();
            await request.delete(`/api/people/${id}`).set('Cookie', cookie.admin).expect(200);
            await commitNow(undefined, 'admin');

            const messages = (await log('?limit=8')).commits.map((c: { message: string }) => c.message).reverse();
            expect(messages).toEqual([
                'Add person: Johann Bach (1685)',
                'Update person: Johann Bach — tags',
                'Upload photo for: Johann Bach',
                'Remove photo from: Johann Bach',
                'Add story: The Voyage',
                'Update story: The Voyage',
                'Delete story: The Voyage',
                'Delete person: Johann Bach',
            ]);
        });

        it('names asset-library operations', async () => {
            const id = await createPerson('Anna', 'Library');
            await commitNow();
            const upload = await request.post('/api/assets/upload').set('Cookie', cookie.editor)
                .attach('files', Buffer.from('fake-jpg-1'), { filename: 'harbour.jpg', contentType: 'image/jpeg' })
                .attach('files', Buffer.from('fake-jpg-2'), { filename: 'quay.jpg', contentType: 'image/jpeg' })
                .expect(200);
            expect(upload.body.uploaded).toHaveLength(2);
            await commitNow();
            await request.post('/api/assets/upload').set('Cookie', cookie.editor)
                .attach('files', Buffer.from('fake-pdf'), { filename: 'letter.pdf', contentType: 'application/pdf' })
                .expect(200);
            await commitNow();
            await request.put('/api/assets/harbour.jpg/meta').set('Cookie', cookie.editor)
                .send({ description: 'The old harbour', date: '1890' }).expect(200);
            await commitNow();
            await request.post(`/api/people/${id}/assets/link`).set('Cookie', cookie.editor)
                .send({ filename: 'letter.pdf' }).expect(200);
            await commitNow();
            await request.delete(`/api/people/${id}/assets/link/letter.pdf`).set('Cookie', cookie.editor).expect(204);
            await commitNow();
            const person = await request.get(`/api/people/${id}`).set('Cookie', cookie.editor).expect(200);
            await request.put(`/api/people/${id}`).set('Cookie', cookie.editor)
                .send({ events: [{ id: 'res-1', type: 'residence', date: '1890' }], _version: person.body._version }).expect(200);
            await commitNow();
            await request.put(`/api/people/${id}/events/res-1/media`).set('Cookie', cookie.editor)
                .attach('file', Buffer.from('fake-jpg-3'), { filename: 'house.jpg', contentType: 'image/jpeg' }).expect(200);
            await commitNow();
            await request.delete('/api/assets/quay.jpg').set('Cookie', cookie.admin).expect(204);
            await commitNow(undefined, 'admin');
            await request.delete('/api/assets/house.jpg?force=true').set('Cookie', cookie.admin).expect(204);
            await commitNow(undefined, 'admin');

            const messages = (await log('?limit=9')).commits.map((c: { message: string }) => c.message).reverse();
            expect(messages).toEqual([
                'Upload 2 files: harbour.jpg, …',
                'Upload file: letter.pdf',
                'Update file details: harbour.jpg — description, date',
                'Link file to: Anna Library — letter.pdf',
                'Unlink file from: Anna Library — letter.pdf',
                'Update person: Anna Library — events',
                'Upload photo for: Anna Library',
                'Delete file: quay.jpg',
                'Delete file: house.jpg',
            ]);
        });
    });

    describe('asset-library commits that span a failure or a mid-request commit', () => {
        const txManager = () => (server as AppInstance).appServices.txManager;

        it('names only the files still queued when a bulk upload outlasts a commit', async () => {
            await commitNow();
            const tx = txManager();
            const original = tx.trackFile.bind(tx);
            // A slow first file: its commit lands before the upload ends
            const spy = vi.spyOn(tx, 'trackFile').mockImplementation(async (...args: Parameters<typeof tx.trackFile>) => {
                await original(...args);
                if (args[0] === path.join('assets', 'slow-first.jpg')) await tx.flush();
            });
            try {
                await request.post('/api/assets/upload').set('Cookie', cookie.editor)
                    .attach('files', Buffer.from('fake-jpg-a'), { filename: 'slow-first.jpg', contentType: 'image/jpeg' })
                    .attach('files', Buffer.from('fake-jpg-b'), { filename: 'then-second.jpg', contentType: 'image/jpeg' })
                    .expect(200);
            } finally {
                spy.mockRestore();
            }
            await commitNow();
            const messages = (await log('?limit=2')).commits.map((c: { message: string }) => c.message).reverse();
            expect(messages).toEqual(['Upload file: slow-first.jpg', 'Upload file: then-second.jpg']);
        });

        // Root ignores the read-only directory used to make the deletion fail
        it.skipIf(process.getuid?.() === 0)('does not call references removed by a failed forced delete a deletion', async () => {
            const id = await createPerson('Stuck', 'File');
            await request.post('/api/assets/upload').set('Cookie', cookie.editor)
                .attach('files', Buffer.from('fake-jpg-s'), { filename: 'stuck.jpg', contentType: 'image/jpeg' })
                .expect(200);
            await request.post(`/api/people/${id}/assets/link`).set('Cookie', cookie.editor)
                .send({ filename: 'stuck.jpg' }).expect(200);
            await commitNow();
            const assetsDir = path.join(dataDir, 'assets');
            fs.chmodSync(assetsDir, 0o555);   // the file cannot be removed
            try {
                await request.delete('/api/assets/stuck.jpg?force=true').set('Cookie', cookie.admin).expect(500);
            } finally {
                fs.chmodSync(assetsDir, 0o755);
            }
            expect(fs.existsSync(path.join(assetsDir, 'stuck.jpg'))).toBe(true);
            await commitNow(undefined, 'admin');
            const [last] = (await log('?limit=1')).commits;
            expect(last.message).toBe('Unlink file everywhere: stuck.jpg');
        });

        it('names story media uploads and removals', async () => {
            const created = await request.post('/api/stories').set('Cookie', cookie.editor)
                .send({ title: 'The Crossing', content: 'Rough seas.' }).expect(201);
            const storyId = created.body.id as string;
            await commitNow();
            const added = await request.put(`/api/stories/${storyId}/media`).set('Cookie', cookie.editor)
                .attach('file', Buffer.from('fake-jpg-m'), { filename: 'map.jpg', contentType: 'image/jpeg' }).expect(200);
            await commitNow();
            const filename = (added.body.metadata.assets as string[]).at(-1)!;
            await request.delete(`/api/stories/${storyId}/media/${filename}`).set('Cookie', cookie.editor).expect(200);
            await commitNow();

            const messages = (await log('?limit=2')).commits.map((c: { message: string }) => c.message).reverse();
            expect(messages).toEqual(['Add file to story: The Crossing', `Remove file from story: The Crossing — ${filename}`]);
        });
    });

    describe('GET /api/system/git-log', () => {
        it('pages through history newest first', async () => {
            const all = await log('?limit=100');
            expect(all.totalCount).toBeGreaterThan(3);
            expect(all.commits).toHaveLength(all.totalCount);
            expect(all.commits[all.totalCount - 1].message).toBe('Initial');

            const page = await log('?limit=2&offset=1');
            expect(page).toMatchObject({ totalCount: all.totalCount, offset: 1, limit: 2 });
            expect(page.commits.map((c: { fullHash: string }) => c.fullHash))
                .toEqual(all.commits.slice(1, 3).map((c: { fullHash: string }) => c.fullHash));
        });

        it('describes each commit', async () => {
            const { commits } = await log('?limit=100');
            const initial = commits[commits.length - 1];
            const initialFiles = await git.listFiles({ fs, dir: dataDir, ref: initial.fullHash });
            expect(initial).toMatchObject({ message: 'Initial', author: 'Server', filesChanged: initialFiles.length });
            expect(initial.hash).toBe(initial.fullHash.slice(0, 7));
            expect(typeof initial.timestamp).toBe('number');
            const add = commits.find((c: { message: string }) => c.message === 'Add person: Johann Bach (1685)');
            expect(add).toMatchObject({ author: 'ed', email: 'ed@example.com', filesChanged: 1 });
        });

        it('defaults and bounds the page size', async () => {
            expect((await log()).limit).toBe(20);
            expect((await log('?limit=1000')).limit).toBe(100);
            await request.get('/api/system/git-log?limit=abc').set('Cookie', cookie.viewer).expect(400);
            await request.get('/api/system/git-log?offset=-1').set('Cookie', cookie.viewer).expect(400);
        });
    });

    describe('GET /api/system/git-log/:hash', () => {
        it('shows each file before and after the commit', async () => {
            const id = await createPerson('Detail', 'Before');
            await commitNow();
            await request.put(`/api/people/${id}`).set('Cookie', cookie.editor)
                .send({ names: [{ first: 'Detail', last: 'After', primary: true }] }).expect(200);
            const { hash } = (await commitNow()).body;

            const res = await request.get(`/api/system/git-log/${hash.slice(0, 7)}`).set('Cookie', cookie.viewer).expect(200);
            expect(res.body).toMatchObject({
                fullHash: hash, hash: hash.slice(0, 7), author: 'ed', email: 'ed@example.com',
                message: 'Update person: Detail After — names', truncated: false, totalFiles: 1,
            });
            expect(res.body.parents).toHaveLength(1);
            expect(res.body.files).toHaveLength(1);
            const [file] = res.body.files;
            expect(file).toMatchObject({ path: `people/${id}.yaml`, status: 'modified', isBinary: false });
            expect(file.before).toContain('last: Before');
            expect(file.after).toContain('last: After');

            const added = await request.get(`/api/system/git-log/${res.body.parents[0]}`).set('Cookie', cookie.viewer).expect(200);
            expect(added.body.files[0]).toMatchObject({ status: 'added', before: null });
        });

        it('marks binary files and truncates large commits', async () => {
            fs.writeFileSync(path.join(dataDir, 'blob.bin'), Buffer.from([0, 1, 2, 0, 255]));
            await git.add({ fs, dir: dataDir, filepath: 'blob.bin' });
            fs.mkdirSync(path.join(dataDir, 'bulk'), { recursive: true });
            for (let i = 0; i < 55; i++) {
                fs.writeFileSync(path.join(dataDir, 'bulk', `f${i}.txt`), `file ${i}`);
                await git.add({ fs, dir: dataDir, filepath: `bulk/f${i}.txt` });
            }
            const oid = await git.commit({ fs, dir: dataDir, message: 'Bulk', author: { name: 'Server', email: 'server@test' } });

            const res = await request.get(`/api/system/git-log/${oid}`).set('Cookie', cookie.viewer).expect(200);
            expect(res.body).toMatchObject({ truncated: true, totalFiles: 56 });
            expect(res.body.files).toHaveLength(50);
            const binary = res.body.files.find((f: { path: string }) => f.path === 'blob.bin');
            expect(binary).toMatchObject({ status: 'added', isBinary: true, before: null, after: null });
        });

        it('returns 404 for an unknown or malformed hash', async () => {
            for (const bad of ['deadbeefdeadbeef', 'not-a-hash', 'HEAD']) {
                const res = await request.get(`/api/system/git-log/${bad}`).set('Cookie', cookie.viewer).expect(404);
                expect(res.body.code).toBe('COMMIT_NOT_FOUND');
            }
        });
    });

    describe('snapshots', () => {
        it('lists snapshots newest first, with their description and tagger', async () => {
            await request.post('/api/system/snapshot').set('Cookie', cookie.editor)
                .send({ name: 'snap-one', description: 'Before cleanup' }).expect(200);
            await new Promise(r => setTimeout(r, 1100)); // tag timestamps are in seconds
            const head = await git.resolveRef({ fs, dir: dataDir, ref: 'HEAD' });
            await git.tag({ fs, dir: dataDir, ref: 'light-tag', object: head });

            const res = await request.get('/api/system/snapshots').set('Cookie', cookie.viewer).expect(200);
            const names = res.body.snapshots.map((s: { name: string }) => s.name);
            expect(names).toEqual(expect.arrayContaining(['snap-one', 'light-tag']));
            const one = res.body.snapshots.find((s: { name: string }) => s.name === 'snap-one');
            expect(one).toMatchObject({ message: 'Before cleanup', taggerName: 'ed' });
            expect(one.targetCommit.fullHash).toMatch(/^[0-9a-f]{40}$/);
            const light = res.body.snapshots.find((s: { name: string }) => s.name === 'light-tag');
            expect(light).toMatchObject({ message: null, taggerName: null, targetCommit: { fullHash: head } });
            const times = res.body.snapshots.map((s: { timestamp: number }) => s.timestamp);
            expect([...times].sort((a, b) => b - a)).toEqual(times);
        });

        it('deletes a snapshot (admin only)', async () => {
            await request.delete('/api/system/snapshots/light-tag').set('Cookie', cookie.editor).expect(403);
            await request.delete('/api/system/snapshots/light-tag').set('Cookie', cookie.admin).expect(204);
            const res = await request.get('/api/system/snapshots').set('Cookie', cookie.viewer).expect(200);
            expect(res.body.snapshots.map((s: { name: string }) => s.name)).not.toContain('light-tag');
            const missing = await request.delete('/api/system/snapshots/light-tag').set('Cookie', cookie.admin).expect(404);
            expect(missing.body.code).toBe('SNAPSHOT_NOT_FOUND');
            await request.delete(`/api/system/snapshots/${encodeURIComponent('../heads/master')}`)
                .set('Cookie', cookie.admin).expect(404);
            expect(await git.resolveRef({ fs, dir: dataDir, ref: 'refs/heads/master' })).toMatch(/^[0-9a-f]{40}$/);
        });

        it('refuses snapshot names that are not valid tag names', async () => {
            const target = path.join(dataDir, 'people', 'escaped.yaml');
            for (const name of ['../../../people/escaped.yaml', 'has space', 'a..b', 'x.lock']) {
                const res = await request.post('/api/system/snapshot').set('Cookie', cookie.editor).send({ name }).expect(400);
                expect(res.body.code).toBe('INVALID_NAME');
            }
            expect(fs.existsSync(target)).toBe(false);
        });

        it('does not show an annotated tag object as a commit', async () => {
            await request.post('/api/system/snapshot').set('Cookie', cookie.editor).send({ name: 'tag-object' }).expect(200);
            const tagOid = await git.resolveRef({ fs, dir: dataDir, ref: 'refs/tags/tag-object' });
            const res = await request.get(`/api/system/git-log/${tagOid}`).set('Cookie', cookie.viewer).expect(404);
            expect(res.body.code).toBe('COMMIT_NOT_FOUND');
        });
    });

    describe('GET /api/people/:id/history', () => {
        it('lists only the commits that changed the person, newest first', async () => {
            const id = await createPerson('History', 'One');
            await commitNow();
            await createPerson('Someone', 'Else');
            await commitNow();
            await rename(id, 'History');
            await commitNow('Rename History');

            const res = await request.get(`/api/people/${id}/history`).set('Cookie', cookie.viewer).expect(200);
            expect(res.body).toMatchObject({ totalCount: 2, offset: 0, limit: 20 });
            expect(res.body.commits.map((c: { message: string }) => c.message))
                .toEqual(['Rename History', 'Add person: History One']);

            const page = await request.get(`/api/people/${id}/history?limit=1&offset=1`).set('Cookie', cookie.viewer).expect(200);
            expect(page.body.commits.map((c: { message: string }) => c.message)).toEqual(['Add person: History One']);
        });

        it('returns 404 for an unknown person', async () => {
            const res = await request.get('/api/people/N_nobody/history').set('Cookie', cookie.viewer).expect(404);
            expect(res.body.code).toBe('PERSON_NOT_FOUND');
        });
    });

    describe('GET /api/system/status', () => {
        it('reports heap metrics and the last hydration', async () => {
            const res = await request.get('/api/system/status').expect(200);
            expect(res.body.heapUsedMB).toBeGreaterThan(0);
            expect(res.body.heapTotalMB).toBeGreaterThanOrEqual(res.body.heapUsedMB);
            expect(res.body.heapLimitMB).toBeGreaterThan(res.body.heapUsedMB);
            expect(typeof res.body.heapWarning).toBe('boolean');
            expect(res.body.hydrationDurationMs).toBeGreaterThanOrEqual(0);
            expect(res.body.cacheHitRatio === null || (res.body.cacheHitRatio >= 0 && res.body.cacheHitRatio <= 1)).toBe(true);
        });
    });

    describe('POST /api/system/restore', () => {
        it('requires confirm: true', async () => {
            const res = await request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ ref: 'HEAD', scope: 'full' }).expect(400);
            expect(res.body.code).toBe('CONFIRM_REQUIRED');
        });

        it('is admin only', async () => {
            for (const who of ['editor', 'viewer'] as const) {
                await request.post('/api/system/restore').set('Cookie', cookie[who])
                    .send({ ref: 'HEAD', scope: 'full', confirm: true }).expect(403);
            }
        });

        it('validates the scope, ref and person', async () => {
            const send = (body: object) => request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ confirm: true, ...body });
            expect((await send({ ref: 'HEAD', scope: 'everything' }).expect(400)).body.code).toBe('VALIDATION_ERROR');
            expect((await send({ scope: 'full' }).expect(400)).body.code).toBe('VALIDATION_ERROR');
            expect((await send({ ref: 'HEAD', scope: 'person' }).expect(400)).body.code).toBe('VALIDATION_ERROR');
            expect((await send({ ref: 'no-such-ref', scope: 'full' }).expect(404)).body.code).toBe('REF_NOT_FOUND');
            expect((await send({ ref: 'HEAD', scope: 'person', personId: 'N_nobody' }).expect(404)).body.code)
                .toBe('PERSON_NOT_FOUND');
        });

        it('restores one person as a new forward commit', async () => {
            const id = await createPerson('Original', 'Restore');
            const { hash: good } = (await commitNow()).body;
            await rename(id, 'Changed');
            await commitNow();
            const countBefore = (await log()).totalCount;

            const res = await request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ ref: good.slice(0, 7), scope: 'person', personId: id, confirm: true }).expect(200);
            expect(res.body).toMatchObject({ scope: 'person', personId: id, ref: good, rebuildTriggered: false });
            expect(res.headers.etag).toBeTruthy();

            const person = await request.get(`/api/people/${id}`).set('Cookie', cookie.viewer).expect(200);
            expect(person.body.names[0].first).toBe('Original');
            const after = await log();
            expect(after.totalCount).toBe(countBefore + 1);
            expect(after.commits[0]).toMatchObject({
                fullHash: res.body.hash,
                message: `Update person: Original Restore (restored from ${good.slice(0, 7)})`,
                author: 'ada',
            });
        });

        it('brings back a deleted person from a snapshot', async () => {
            const id = await createPerson('Deleted', 'Later');
            await commitNow();
            await request.post('/api/system/snapshot').set('Cookie', cookie.editor).send({ name: 'with-deleted' }).expect(200);
            await request.delete(`/api/people/${id}`).set('Cookie', cookie.admin).expect(200);
            await commitNow(undefined, 'admin');
            await request.get(`/api/people/${id}`).set('Cookie', cookie.viewer).expect(404);

            await request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ ref: 'with-deleted', scope: 'person', personId: id, confirm: true }).expect(200);
            const person = await request.get(`/api/people/${id}`).set('Cookie', cookie.viewer).expect(200);
            expect(person.body.names[0].first).toBe('Deleted');
            const search = await request.get('/api/search?q=Deleted').set('Cookie', cookie.viewer).expect(200);
            expect(search.body.people.map((p: { id: string }) => p.id)).toContain(id);
        });

        it('restores the whole repository and rebuilds the graph', async () => {
            await request.post('/api/system/snapshot').set('Cookie', cookie.editor).send({ name: 'before-late' }).expect(200);
            const late = await createPerson('Late', 'Arrival');
            await rename(late, 'Late'); // still pending when the restore starts

            const res = await request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ ref: 'before-late', scope: 'full', confirm: true }).expect(200);
            expect(res.body).toMatchObject({ scope: 'full', rebuildTriggered: true });
            await waitUntilReady();

            await request.get(`/api/people/${late}`).set('Cookie', cookie.viewer).expect(404);
            expect(fs.existsSync(path.join(dataDir, 'people', `${late}.yaml`))).toBe(false);
            const status = await request.get('/api/system/git-status').set('Cookie', cookie.viewer).expect(200);
            expect(status.body).toMatchObject({ branch: null, dirty: false, hasPending: false });
            const snapshots = (await request.get('/api/system/snapshots').set('Cookie', cookie.viewer)).body.snapshots;
            const target = snapshots.find((s: { name: string }) => s.name === 'before-late').targetCommit.fullHash;
            expect(status.body.lastCommit.fullHash).toBe(target);

            // The pending write was committed before the checkout, so it is still in history
            const master = await git.log({ fs, dir: dataDir, ref: 'refs/heads/master', depth: 5 });
            expect(master.some(c => c.commit.message.includes('Late'))).toBe(true);

            // Edits after a full restore still commit (on the detached HEAD)
            const id = await createPerson('After', 'Restore');
            await commitNow();
            const top = await log('?limit=1');
            expect(top.commits[0].message).toBe('Add person: After Restore');
            await request.get(`/api/people/${id}`).set('Cookie', cookie.viewer).expect(200);
        });

        it('refuses an edit that was in flight when a full restore ran', async () => {
            const id = await createPerson('Inflight', 'Restore');
            await commitNow();
            await request.post('/api/system/snapshot').set('Cookie', cookie.editor).send({ name: 'before-inflight' }).expect(200);
            const file = path.join(dataDir, 'people', `${id}.yaml`);
            const restoredText = fs.readFileSync(file, 'utf8');

            // Hold the person's edit lock so the PUT is in flight (past the hydration guard)
            const { editCoordinator } = (server as AppInstance).appServices;
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            let held!: () => void;
            const holding = new Promise<void>(resolve => { held = resolve; });
            const key = path.join('people', `${id}.yaml`);
            const lock = editCoordinator.runExclusive(key, async () => { held(); await gate; });
            await holding;
            // Resolves when the PUT asks for the person's lock (it is then past the hydration guard)
            let queued!: () => void;
            const putQueued = new Promise<void>(resolve => { queued = resolve; });
            const original = editCoordinator.runExclusive.bind(editCoordinator);
            const spy = vi.spyOn(editCoordinator, 'runExclusive').mockImplementation((k, fn) => {
                if (k === key) queued();
                return original(k, fn);
            });
            const put = request.put(`/api/people/${id}`).set('Cookie', cookie.editor)
                .send({ names: [{ first: 'Stale', last: 'Edit', primary: true }] })
                .then(res => res);
            await putQueued;
            spy.mockRestore();

            await request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ ref: 'before-inflight', scope: 'full', confirm: true }).expect(200);
            await waitUntilReady();
            release();
            await lock;

            const res = await put;
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('REPO_RESTORED');
            expect(fs.readFileSync(file, 'utf8')).toBe(restoredText);
            const status = await request.get('/api/system/git-status').set('Cookie', cookie.viewer).expect(200);
            expect(status.body).toMatchObject({ hasPending: false, dirty: false });
        });
    });
});

describe('Git history API without a git repository', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;

    beforeAll(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-history-nogit-'));
        fs.mkdirSync(path.join(dataDir, 'people'));
        // A server starts a repository in a folder without one (§7.4) unless told not to
        ({ server, request } = await startServer(dataDir, { initRepo: false }));
    });

    afterAll(async () => {
        await server?.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('reports an empty status, log and snapshot list', async () => {
        const status = await request.get('/api/system/git-status').expect(200);
        expect(status.body).toEqual({ branch: null, dirty: false, pendingFiles: [], hasPending: false, lastCommit: null });
        const log = await request.get('/api/system/git-log').expect(200);
        expect(log.body).toEqual({ commits: [], totalCount: 0, offset: 0, limit: 20 });
        const snapshots = await request.get('/api/system/snapshots').expect(200);
        expect(snapshots.body).toEqual({ snapshots: [] });
        await request.get('/api/system/git-log/abcdef0').expect(404);
    });
});

describe('GEDCOM import commits', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const gedcom = `0 HEAD
1 GEDC
2 VERS 5.5.1
1 CHAR UTF-8
0 @I1@ INDI
1 NAME Anna /Bach/
1 SEX F
0 @I2@ INDI
1 NAME Carl /Bach/
1 SEX M
0 TRLR`;

    beforeAll(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-history-gedcom-'));
        fs.mkdirSync(path.join(dataDir, 'people'));
        fs.writeFileSync(path.join(dataDir, '.gitignore'), '_meta/.graph-cache.json\n_meta/.search-index.json\n');
        fs.writeFileSync(path.join(dataDir, 'people', 'N_old.yaml'), yaml.dump({
            version: '5.1', id: 'N_old', names: [{ first: 'Old', last: 'Person', primary: true }], sex: 'U',
        }));
        await git.init({ fs, dir: dataDir });
        await git.add({ fs, dir: dataDir, filepath: '.' });
        await git.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'Server', email: 'server@test' } });
        ({ server, request } = await startServer(dataDir));
        for (let i = 0; i < 200 && (await request.get('/api/system/status')).body.hydrationState !== 'ready'; i++) {
            await new Promise(r => setTimeout(r, 25));
        }
    });

    afterAll(async () => {
        await server?.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('commits a replace import as one import commit, including the removed files', async () => {
        await request.post('/api/import/gedcom')
            .attach('file', Buffer.from(gedcom), { filename: 'Bach-Family.ged', contentType: 'text/plain' })
            .field('mode', 'replace')
            .expect(200);

        const { commits } = (await request.get('/api/system/git-log').expect(200)).body;
        expect(commits[0]).toMatchObject({ message: 'Import 2 people from Bach-Family.ged' });
        const files = await git.listFiles({ fs, dir: dataDir, ref: 'HEAD' });
        expect(files).not.toContain('people/N_old.yaml');
        expect(files.filter(f => f.startsWith('people/'))).toHaveLength(2);
        const status = await request.get('/api/system/git-status').expect(200);
        expect(status.body).toMatchObject({ dirty: false, hasPending: false });
    });
});
