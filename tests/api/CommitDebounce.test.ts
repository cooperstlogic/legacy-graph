// Commit debounce configuration (SPECIFICATION.md §7.1, COMMIT_DEBOUNCE_MS).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import supertest from 'supertest';
import git from 'isomorphic-git';
import * as fs from 'fs';
import { createServer, parseCommitDebounceMs } from '../../src/server';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

describe('parseCommitDebounceMs', () => {
    it('is undefined (the default) when unset or blank', () => {
        expect(parseCommitDebounceMs(undefined)).toBeUndefined();
        expect(parseCommitDebounceMs(' ')).toBeUndefined();
    });

    it('accepts a non-negative integer number of milliseconds', () => {
        expect(parseCommitDebounceMs('0')).toBe(0);
        expect(parseCommitDebounceMs(' 600000 ')).toBe(600000);
    });

    it('rejects anything else', () => {
        for (const bad of ['-1', '1.5', 'soon', '10ms', '1e3']) {
            expect(() => parseCommitDebounceMs(bad), bad).toThrow(/COMMIT_DEBOUNCE_MS/);
        }
    });
});

describe('commitDebounceMs server option', () => {
    let server: FastifyInstance | undefined;
    let dataDir: string | undefined;

    afterEach(async () => {
        await server?.close();
        if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
        server = undefined;
        dataDir = undefined;
    });

    async function start(commitDebounceMs: number) {
        dataDir = createFixtureDataDir('commit-debounce');
        await git.init({ fs, dir: dataDir });
        await git.add({ fs, dir: dataDir, filepath: '.' });
        await git.commit({ fs, dir: dataDir, message: 'Initial', author: { name: 'Server', email: 'server@test' } });
        server = await createServer({ logger: false, dataDir, commitDebounceMs });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 0;
        return supertest(`http://localhost:${port}`);
    }

    async function createPerson(request: ReturnType<typeof supertest>) {
        await request.post('/api/people')
            .send({ names: [{ first: 'Debounce', last: 'Tester', primary: true }], sex: 'F' })
            .expect(201);
    }

    it('keeps writes pending for the configured window', async () => {
        const request = await start(60_000);
        await createPerson(request);
        await new Promise(r => setTimeout(r, 300));
        const status = (await request.get('/api/system/git-status').expect(200)).body;
        expect(status.hasPending).toBe(true);
        expect(status.pendingFiles).toEqual(['Debounce Tester']);
    });

    it('commits once the configured window has passed', async () => {
        const request = await start(50);
        await createPerson(request);
        // Wait for the commit itself: the pending list empties when a commit starts, before
        // it has landed, so `hasPending: false` alone does not mean it is in history yet
        await vi.waitFor(async () => {
            const status = (await request.get('/api/system/git-status').expect(200)).body;
            expect(status.lastCommit.message).toMatch(/Debounce Tester/);
            expect(status.hasPending).toBe(false);
        }, { timeout: 10_000, interval: 25 });
    });
});
