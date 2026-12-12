// POST /api/system/branch: leave detached HEAD after a full restore (SPECIFICATION.md §7.2).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import git from 'isomorphic-git';
import * as fs from 'fs';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';
import type { AppInstance } from '../../src/api/types';

const PASSWORD = 'git-branch-test-password';

describe('POST /api/system/branch', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const cookie: Record<'admin' | 'editor' | 'viewer', string> = { admin: '', editor: '', viewer: '' };

    const branch = (body: object, who: keyof typeof cookie = 'admin') =>
        request.post('/api/system/branch').set('Cookie', cookie[who]).send(body);
    const status = async () => (await request.get('/api/system/git-status').set('Cookie', cookie.viewer).expect(200)).body;
    const createPerson = async (first: string) => (await request.post('/api/people').set('Cookie', cookie.editor)
        .send({ names: [{ first, last: 'Branch', primary: true }], sex: 'U' }).expect(201)).body.id as string;
    const waitUntilReady = async () => {
        for (let i = 0; i < 200; i++) {
            if ((await request.get('/api/system/status')).body.hydrationState === 'ready') return;
            await new Promise(r => setTimeout(r, 25));
        }
        throw new Error('hydration did not finish');
    };

    beforeAll(async () => {
        dataDir = createFixtureDataDir('git-branch-test');
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await git.init({ fs, dir: dataDir });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump({
            jwt_secret: 'git-branch-test-jwt-secret-at-least-32-characters',
            users: [
                { username: 'ada', password_hash: hash, role: 'admin' },
                { username: 'ed', password_hash: hash, role: 'editor' },
                { username: 'vi', password_hash: hash, role: 'viewer' },
            ],
        }));
        fs.appendFileSync(path.join(dataDir, '.gitignore'), '_meta/auth.yaml\n');
        await git.add({ fs, dir: dataDir, filepath: '.' });
        await git.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'Server', email: 'server@test' } });

        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        request = supertest(`http://localhost:${typeof address === 'object' && address ? address.port : 0}`);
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

    it('is admin-only', async () => {
        await branch({ name: 'nope' }, 'editor').expect(403);
        await branch({ name: 'nope' }, 'viewer').expect(403);
    });

    it('refuses a missing or invalid branch name', async () => {
        for (const body of [{}, { name: '' }, { name: 42 }]) {
            expect((await branch(body).expect(400)).body.code).toBe('VALIDATION_ERROR');
        }
        for (const name of ['has space', 'HEAD', '-leading-dash', 'a..b', 'ends.lock', 'x/', '.hidden', 'a~1']) {
            expect((await branch({ name }).expect(400)).body.code, name).toBe('INVALID_NAME');
        }
    });

    it('refuses a branch that exists', async () => {
        expect((await branch({ name: 'master' }).expect(409)).body.code).toBe('BRANCH_EXISTS');
    });

    it('refuses names that clash with a branch by case or as a folder, without moving HEAD', async () => {
        const head = await git.resolveRef({ fs, dir: dataDir, ref: 'HEAD' });
        // Case-insensitive disks (macOS, Windows) cannot hold both; "master/x" and "master"
        // cannot both be refs (one would be a file and a folder)
        for (const name of ['Master', 'MASTER', 'master/x', 'Master/x']) {
            expect((await branch({ name }).expect(409)).body.code, name).toBe('BRANCH_EXISTS');
        }
        await git.branch({ fs, dir: dataDir, ref: 'topic/one' });
        for (const name of ['topic', 'Topic', 'topic/one/deeper']) {
            expect((await branch({ name }).expect(409)).body.code, name).toBe('BRANCH_EXISTS');
        }
        await git.deleteBranch({ fs, dir: dataDir, ref: 'topic/one' });
        expect(await git.resolveRef({ fs, dir: dataDir, ref: 'HEAD' })).toBe(head);
        expect((await status()).branch).toBe('master');
    });

    it('after a full restore, starts a branch at the restored commit and moves HEAD onto it', async () => {
        await request.post('/api/system/snapshot').set('Cookie', cookie.editor).send({ name: 'base' }).expect(200);
        const later = await createPerson('Later');
        await request.post('/api/system/commit').set('Cookie', cookie.editor).send({}).expect(200);
        const masterBefore = await git.resolveRef({ fs, dir: dataDir, ref: 'refs/heads/master' });

        // Hold the rebuild's worker: once the restore has answered, clients must see the
        // rebuild (HydrationProgress reconnects when the status reports loading)
        const { graphEngine } = (server as AppInstance).appServices;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const engine = graphEngine as unknown as { runWorker: (full: boolean) => Promise<unknown> };
        const runWorker = engine.runWorker.bind(graphEngine);
        const spy = vi.spyOn(engine, 'runWorker').mockImplementation(async (full) => { await gate; return runWorker(full); });
        try {
            await request.post('/api/system/restore').set('Cookie', cookie.admin)
                .send({ ref: 'base', scope: 'full', confirm: true }).expect(200);
            expect((await request.get('/api/system/status')).body.hydrationState).toBe('loading');
            await request.get('/api/people').set('Cookie', cookie.viewer).expect(503);
        } finally {
            release();
            spy.mockRestore();
        }
        await waitUntilReady();
        expect((await status()).branch).toBeNull();

        // An edit pending when the branch is made is committed first, so it lands on the branch
        await createPerson('Pending');
        const res = await branch({ name: 'recovered/base' }).expect(200);
        const head = await git.resolveRef({ fs, dir: dataDir, ref: 'HEAD' });
        expect(res.body).toEqual({ branch: 'recovered/base', hash: head });
        expect(await git.resolveRef({ fs, dir: dataDir, ref: 'refs/heads/recovered/base' })).toBe(head);
        const after = await status();
        expect(after).toMatchObject({ branch: 'recovered/base', hasPending: false, dirty: false });
        expect(after.lastCommit.message).toBe('Add person: Pending Branch');

        // Later commits move the new branch; the old branch keeps its history
        await createPerson('Onbranch');
        await request.post('/api/system/commit').set('Cookie', cookie.editor).send({}).expect(200);
        const tip = await git.log({ fs, dir: dataDir, ref: 'refs/heads/recovered/base', depth: 1 });
        expect(tip[0].commit.message).toMatch(/^Add person: Onbranch Branch/);
        expect(await git.resolveRef({ fs, dir: dataDir, ref: 'refs/heads/master' })).toBe(masterBefore);
        await request.get(`/api/people/${later}`).set('Cookie', cookie.viewer).expect(404);
    });

    it('does not refuse an edit that was in flight (the working tree is unchanged)', async () => {
        const id = await createPerson('Steady');
        // Hold the person's edit lock so the PUT is in flight (past the hydration guard)
        const { editCoordinator } = (server as AppInstance).appServices;
        const key = path.join('people', `${id}.yaml`);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let held!: () => void;
        const holding = new Promise<void>(resolve => { held = resolve; });
        const lock = editCoordinator.runExclusive(key, async () => { held(); await gate; });
        await holding;
        let queued!: () => void;
        const putQueued = new Promise<void>(resolve => { queued = resolve; });
        const original = editCoordinator.runExclusive.bind(editCoordinator);
        const spy = vi.spyOn(editCoordinator, 'runExclusive').mockImplementation((k, fn) => {
            if (k === key) queued();
            return original(k, fn);
        });
        const put = request.put(`/api/people/${id}`).set('Cookie', cookie.editor)
            .send({ names: [{ first: 'Steadier', last: 'Branch', primary: true }] })
            .then(res => res);
        await putQueued;
        spy.mockRestore();

        await branch({ name: 'while-editing' }).expect(200);
        release();
        await lock;
        expect((await put).status).toBe(200);
    });
});
