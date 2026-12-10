// In-app user management (SPECIFICATION.md §7.3 User management).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import gitLib from 'isomorphic-git';
import * as fs from 'fs';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';
import { loadAuthConfig } from '../../src/api/middleware/auth';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const PASSWORD = 'user-mgmt-test-password';

describe('User management', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const authPath = () => path.join(dataDir, '_meta', 'auth.yaml');

    beforeEach(async () => {
        dataDir = createFixtureDataDir('user-mgmt-test');
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await gitLib.init({ fs, dir: dataDir });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(authPath(), yaml.dump({
            jwt_secret: 'user-mgmt-test-jwt-secret-at-least-32-chars',
            users: [
                { username: 'boss', password_hash: hash }, // no role: admin
                { username: 'ed', password_hash: hash, role: 'editor', email: 'ed@example.com' },
            ],
        }));
        server = await createServer({ logger: false, dataDir, authReloadIntervalMs: 0 });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);
    });

    afterEach(async () => {
        await server.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    async function login(username: string, password = PASSWORD): Promise<string> {
        const res = await request.post('/api/auth/login').send({ username, password });
        expect(res.status).toBe(200);
        return (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    }

    it('lists users without secrets, for admins only', async () => {
        const boss = await login('boss');
        const res = await request.get('/api/users').set('Cookie', boss).expect(200);
        expect(res.body).toEqual({
            users: [
                { username: 'boss', role: 'admin', email: null },
                { username: 'ed', role: 'editor', email: 'ed@example.com' },
            ],
        });
        const ed = await login('ed');
        expect((await request.get('/api/users').set('Cookie', ed)).status).toBe(403);
    });

    it('adds a user who can then sign in', async () => {
        const boss = await login('boss');
        const res = await request.post('/api/users').set('Cookie', boss)
            .send({ username: 'vic', password: 'vic long password', role: 'viewer' });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({ username: 'vic', role: 'viewer', email: null });
        const vic = await login('vic', 'vic long password');
        expect((await request.get('/api/auth/session').set('Cookie', vic)).body.role).toBe('viewer');

        const config = await loadAuthConfig(dataDir);
        expect(bcrypt.compareSync('vic long password', config!.users[2].password_hash)).toBe(true);
        expect(fs.statSync(authPath()).mode & 0o777).toBe(0o600);
    });

    it('validates new users', async () => {
        const boss = await login('boss');
        const bad = [
            { username: 'ed', password: 'long enough password', role: 'editor' },
            { username: 'x', password: 'short', role: 'editor' },
            { username: 'bad name', password: 'long enough password', role: 'editor' },
            { username: 'y', password: 'long enough password', role: 'owner' },
        ];
        const statuses = [];
        for (const body of bad) statuses.push((await request.post('/api/users').set('Cookie', boss).send(body)).status);
        expect(statuses).toEqual([409, 400, 400, 400]);
    });

    it('changes a role and resets a password, ending that user’s sessions', async () => {
        const boss = await login('boss');
        const ed = await login('ed');
        const res = await request.patch('/api/users/ed').set('Cookie', boss)
            .send({ role: 'viewer', password: 'reset long password' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ username: 'ed', role: 'viewer', email: 'ed@example.com' });

        expect((await request.get('/api/people').set('Cookie', ed)).status).toBe(401);
        const fresh = await login('ed', 'reset long password');
        expect((await request.get('/api/auth/session').set('Cookie', fresh)).body.role).toBe('viewer');
        await request.get('/api/people').set('Cookie', boss).expect(200);
    });

    it('updates and clears an email without ending sessions', async () => {
        const boss = await login('boss');
        const ed = await login('ed');
        await request.patch('/api/users/ed').set('Cookie', boss).send({ email: null }).expect(200);
        expect((await request.get('/api/users').set('Cookie', boss)).body.users[1].email).toBeNull();
        await request.get('/api/people').set('Cookie', ed).expect(200);
    });

    it('removes a user, ending their sessions', async () => {
        const boss = await login('boss');
        const ed = await login('ed');
        await request.delete('/api/users/ed').set('Cookie', boss).expect(204);
        expect((await request.get('/api/people').set('Cookie', ed)).status).toBe(401);
        expect((await request.delete('/api/users/ed').set('Cookie', boss)).status).toBe(404);
    });

    it('never removes or demotes the last admin', async () => {
        const boss = await login('boss');
        const demote = await request.patch('/api/users/boss').set('Cookie', boss).send({ role: 'editor' });
        expect(demote.status).toBe(409);
        expect(demote.body.code).toBe('LAST_ADMIN');
        const remove = await request.delete('/api/users/boss').set('Cookie', boss);
        expect(remove.status).toBe(409);
        expect(remove.body.code).toBe('LAST_ADMIN');

        // With a second admin, the first can step down
        await request.patch('/api/users/ed').set('Cookie', boss).send({ role: 'admin' }).expect(200);
        await request.patch('/api/users/boss').set('Cookie', boss).send({ role: 'editor' }).expect(200);
    });

    it('lets any user change their own password and stay signed in', async () => {
        const ed = await login('ed');
        const other = await login('ed'); // another browser

        const wrong = await request.post('/api/auth/password').set('Cookie', ed)
            .send({ currentPassword: 'not it at all', newPassword: 'my new long password' });
        expect(wrong.status).toBe(400);
        expect(wrong.body.code).toBe('WRONG_PASSWORD');

        const short = await request.post('/api/auth/password').set('Cookie', ed)
            .send({ currentPassword: PASSWORD, newPassword: 'short' });
        expect(short.status).toBe(400);

        const res = await request.post('/api/auth/password').set('Cookie', ed)
            .send({ currentPassword: PASSWORD, newPassword: 'my new long password' });
        expect(res.status).toBe(200);
        const renewed = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];

        await request.get('/api/people').set('Cookie', renewed).expect(200);
        expect((await request.get('/api/people').set('Cookie', other)).status).toBe(401);
        await login('ed', 'my new long password');
    });

    it('rejects email addresses the auth file schema would refuse', async () => {
        const boss = await login('boss');
        const statuses: number[] = [];
        for (const email of ['a>b@example.com', 'x<y@example.com', 'a@b']) {
            statuses.push((await request.post('/api/users').set('Cookie', boss)
                .send({ username: 'vic', password: 'vic long password', role: 'viewer', email })).status);
            statuses.push((await request.patch('/api/users/ed').set('Cookie', boss).send({ email })).status);
        }
        expect(statuses).toEqual([400, 400, 400, 400, 400, 400]);
        // The file still loads, so the server can boot again
        expect((await loadAuthConfig(dataDir))!.users).toHaveLength(2);
    });

    it('keeps an admin signed in when they change their own password or role', async () => {
        const boss = await login('boss');
        const res = await request.patch('/api/users/boss').set('Cookie', boss)
            .send({ password: 'boss new long password' });
        expect(res.status).toBe(200);
        const renewed = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        await request.get('/api/users').set('Cookie', renewed).expect(200);
        expect((await request.get('/api/people').set('Cookie', boss)).status).toBe(401);
    });

    it('issues the renewed cookie for the password it set, not a later change', async () => {
        const ed = await login('ed');
        // An admin resets ed's password right after ed's own change is written.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reaching into app services
        const store = (server as any).appServices.authStore;
        const original = store.update.bind(store);
        let raced = false;
        store.update = async (change: unknown) => {
            const result = await original(change);
            if (!raced) {
                raced = true;
                await original(async (config: { users: Array<{ username: string; token_version?: number }> }) => ({
                    config: {
                        ...config,
                        users: config.users.map(u => u.username === 'ed' ? { ...u, token_version: (u.token_version ?? 0) + 1 } : u),
                    },
                    result: null,
                }));
            }
            return result;
        };
        const res = await request.post('/api/auth/password').set('Cookie', ed)
            .send({ currentPassword: PASSWORD, newPassword: 'my new long password' });
        expect(res.status).toBe(200);
        const renewed = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        expect((await request.get('/api/people').set('Cookie', renewed)).status).toBe(401);
    });

    it('lets a user change their password when the file has no admin', async () => {
        const config = await loadAuthConfig(dataDir);
        fs.writeFileSync(authPath(), yaml.dump({
            ...config,
            users: config!.users.map(u => ({ ...u, role: 'editor' })),
        }));
        const ed = await login('ed');
        await request.post('/api/auth/password').set('Cookie', ed)
            .send({ currentPassword: PASSWORD, newPassword: 'my new long password' }).expect(200);
    });

    it('refuses changes while auth.yaml on disk is invalid, leaving the file alone', async () => {
        const boss = await login('boss');
        const broken = 'users: [this is not valid\n';
        fs.writeFileSync(authPath(), broken);
        const res = await request.patch('/api/users/ed').set('Cookie', boss).send({ email: 'new@example.com' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('AUTH_FILE_INVALID');
        expect(fs.readFileSync(authPath(), 'utf-8')).toBe(broken);
    });

    it('rate-limits password resets but not other user edits', async () => {
        const boss = await login('boss');
        const statuses: number[] = [];
        for (let i = 0; i < 11; i++) {
            statuses.push((await request.patch('/api/users/ed').set('Cookie', boss).send({ email: `ed${i}@example.com` })).status);
        }
        expect(statuses.every(s => s === 200)).toBe(true);
        const resets: number[] = [];
        for (let i = 0; i < 11; i++) {
            resets.push((await request.patch('/api/users/ed').set('Cookie', boss).send({ password: 'short' })).status);
        }
        expect(resets.slice(0, 10).every(s => s === 400)).toBe(true);
        expect(resets[10]).toBe(429);
    });

    it('rate-limits password changes', async () => {
        const ed = await login('ed');
        const statuses: number[] = [];
        for (let i = 0; i < 11; i++) {
            statuses.push((await request.post('/api/auth/password').set('Cookie', ed)
                .send({ currentPassword: 'wrong wrong wrong', newPassword: 'my new long password' })).status);
        }
        expect(statuses.slice(0, 10).every(s => s === 400)).toBe(true);
        expect(statuses[10]).toBe(429);
    });
});

describe('User management with auth off', () => {
    it('refuses to manage users', async () => {
        const dataDir = createFixtureDataDir('user-mgmt-noauth');
        await gitLib.init({ fs, dir: dataDir });
        const server = await createServer({ logger: false, dataDir });
        try {
            const res = await server.inject({ method: 'POST', url: '/api/users', payload: { username: 'a', password: 'long enough password', role: 'admin' } });
            expect(res.statusCode).toBe(409);
            expect(res.json().code).toBe('AUTH_NOT_CONFIGURED');
            expect(fs.existsSync(path.join(dataDir, '_meta', 'auth.yaml'))).toBe(false);
        } finally {
            await server.close();
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    });
});
