// Commits are authored by the signed-in user (SPECIFICATION.md §7.1 Commit Author).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import gitLib from 'isomorphic-git';
import * as fs from 'fs';
import * as path from 'path';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { createServer } from '../../src/server';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const PASSWORD = 'git-author-test-password';

describe('Git commit authors', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;
    const cookies: Record<string, string> = {};

    beforeAll(async () => {
        dataDir = createFixtureDataDir('git-authors-test');
        fs.mkdirSync(path.join(dataDir, '_meta'), { recursive: true });
        await gitLib.init({ fs, dir: dataDir });
        await gitLib.setConfig({ fs, dir: dataDir, path: 'user.name', value: 'Server' });
        await gitLib.setConfig({ fs, dir: dataDir, path: 'user.email', value: 'server@test' });
        const hash = bcrypt.hashSync(PASSWORD, 4);
        fs.writeFileSync(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump({
            jwt_secret: 'git-authors-test-jwt-secret-at-least-32-chars',
            users: [
                { username: 'alice', password_hash: hash, role: 'editor', email: 'alice@example.com' },
                { username: 'bob', password_hash: hash, role: 'editor' },
            ],
        }));
        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);
        for (const username of ['alice', 'bob']) {
            const res = await request.post('/api/auth/login').send({ username, password: PASSWORD }).expect(200);
            cookies[username] = (res.headers['set-cookie'] as unknown as string[])[0].split(';')[0];
        }
    });

    afterAll(async () => {
        await server?.close(); // no-op if the test already closed it
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('commits each user’s edits as that user', async () => {
        await request.post('/api/people').set('Cookie', cookies.alice)
            .send({ names: [{ first: 'Ann', last: 'Alice', primary: true }], sex: 'F' }).expect(201);
        await request.post('/api/stories').set('Cookie', cookies.bob)
            .send({ title: 'Bob story', content: 'Written by bob' }).expect(201);

        await server.close(); // flushes pending commits

        const commits = await gitLib.log({ fs, dir: dataDir });
        const authors = commits.map(c => `${c.commit.author.name} <${c.commit.author.email}>`);
        expect(authors).toContain('alice <alice@example.com>');
        expect(authors).toContain('bob <bob@legacygraph.local>');
        for (const c of commits) expect(c.commit.committer.name).toBe('Server');
    });
});
