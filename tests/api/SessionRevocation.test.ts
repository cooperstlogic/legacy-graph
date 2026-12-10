// Session revocation and auth.yaml reloading (SPECIFICATION.md §7.3 Session revocation).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import gitLib from 'isomorphic-git';
import * as fs from 'fs';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import jwt from 'jsonwebtoken';
import { createServer } from '../../src/server';
import { setUserPassword } from '../../src/core/authUsers';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const PASSWORD = 'revocation-test-password';

describe('Session revocation', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const authPath = () => path.join(dataDir, '_meta', 'auth.yaml');

    beforeEach(async () => {
        dataDir = createFixtureDataDir('revocation-test');
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await gitLib.init({ fs, dir: dataDir });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(authPath(), yaml.dump({
            jwt_secret: 'revocation-test-jwt-secret-at-least-32-chars',
            users: [
                { username: 'admin', password_hash: hash, role: 'admin' },
                { username: 'ed', password_hash: hash, role: 'editor' },
            ],
        }));
        server = await createServer({ logger: false, dataDir });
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
        const res = await request.post('/api/auth/login').send({ username, password }).expect(200);
        return (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
    }

    // Make a change to auth.yaml. The modification time is put back afterwards, as on a
    // filesystem with coarse timestamps: the server must notice the change regardless.
    async function afterAuthFileChange(change: () => Promise<void> | void) {
        const { atime, mtime } = fs.statSync(authPath());
        await change();
        fs.utimesSync(authPath(), atime, mtime);
    }

    function editAuthFile(edit: (config: { jwt_secret: string; users: Record<string, unknown>[] }) => void) {
        const config = yaml.load(fs.readFileSync(authPath(), 'utf8')) as { jwt_secret: string; users: Record<string, unknown>[] };
        edit(config);
        fs.writeFileSync(authPath(), yaml.dump(config));
    }

    it('ends a user’s sessions when their password changes on disk (CLI)', async () => {
        const cookie = await login('ed');
        await request.get('/api/people').set('Cookie', cookie).expect(200);

        await afterAuthFileChange(() => setUserPassword(dataDir, 'ed', 'a new long password!').then(() => {}));

        const res = await request.get('/api/people').set('Cookie', cookie);
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('INVALID_TOKEN');
        expect((await request.get('/api/auth/session').set('Cookie', cookie)).body.username).toBeNull();

        // The new password works without a restart
        const fresh = await login('ed', 'a new long password!');
        await request.get('/api/people').set('Cookie', fresh).expect(200);
    });

    it('ends a user’s sessions when their role changes, and applies the new role', async () => {
        const cookie = await login('ed');
        await afterAuthFileChange(() => setUserPassword(dataDir, 'ed', PASSWORD, { role: 'viewer' }).then(() => {}));
        expect((await request.get('/api/people').set('Cookie', cookie)).status).toBe(401);

        const fresh = await login('ed');
        expect((await request.get('/api/auth/session').set('Cookie', fresh)).body.role).toBe('viewer');
    });

    it('ends a removed user’s sessions', async () => {
        const cookie = await login('ed');
        await afterAuthFileChange(() => editAuthFile(config => {
            config.users = config.users.filter(u => u.username !== 'ed');
        }));
        expect((await request.get('/api/people').set('Cookie', cookie)).status).toBe(401);
    });

    it('lets a user added on disk sign in without a restart', async () => {
        await afterAuthFileChange(() => setUserPassword(dataDir, 'newbie', 'newbie long password').then(() => {}));
        await login('newbie', 'newbie long password');
    });

    it('keeps the last valid config when auth.yaml becomes invalid', async () => {
        const cookie = await login('ed');
        await afterAuthFileChange(() => fs.writeFileSync(authPath(), 'users: [not valid'));
        await request.get('/api/people').set('Cookie', cookie).expect(200);
    });

    it('stays locked when auth.yaml is deleted while running', async () => {
        const cookie = await login('ed');
        fs.rmSync(authPath());
        expect((await request.get('/api/people')).status).toBe(401);
        await request.get('/api/people').set('Cookie', cookie).expect(200);
    });

    it('does not end other users’ sessions', async () => {
        const adminCookie = await login('admin');
        await afterAuthFileChange(() => setUserPassword(dataDir, 'ed', 'a new long password!').then(() => {}));
        await request.get('/api/people').set('Cookie', adminCookie).expect(200);
    });

    it('ends a user’s sessions when their password hash is changed by hand', async () => {
        const cookie = await login('ed');
        await afterAuthFileChange(() => editAuthFile(config => {
            config.users.find(u => u.username === 'ed')!.password_hash = bcrypt.hashSync('a new long password!', 4);
        }));
        expect((await request.get('/api/people').set('Cookie', cookie)).status).toBe(401);
        await login('ed', 'a new long password!');
    });

    it('ends a user’s sessions when their role is changed by hand', async () => {
        const cookie = await login('ed');
        await afterAuthFileChange(() => editAuthFile(config => {
            config.users.find(u => u.username === 'ed')!.role = 'viewer';
        }));
        expect((await request.get('/api/people').set('Cookie', cookie)).status).toBe(401);
    });

    it('applies a change to the very next request', async () => {
        const cookie = await login('ed');
        await request.get('/api/people').set('Cookie', cookie).expect(200);
        await setUserPassword(dataDir, 'ed', 'a new long password!');
        expect((await request.get('/api/people').set('Cookie', cookie)).status).toBe(401);
    });

    it('rejects a token issued without a session fingerprint', async () => {
        const config = yaml.load(fs.readFileSync(authPath(), 'utf8')) as { jwt_secret: string };
        const legacy = jwt.sign({ username: 'ed' }, config.jwt_secret, { expiresIn: '1h' });
        expect((await request.get('/api/people').set('Cookie', `token=${legacy}`)).status).toBe(401);
    });
});
