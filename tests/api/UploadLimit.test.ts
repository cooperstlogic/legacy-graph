// tests/api/UploadLimit.test.ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { createServer } from '../../src/server';
import supertest from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import { createFixtureDataDir } from '../fixtures/fixtureDataDir';

const DATA_DIR = createFixtureDataDir('upload-limit-test');
const PERSON = '/api/people/N_test-import-2000-fixture';
const LIMIT = 50 * 1024 * 1024;

describe('an upload over 50 MB is refused and leaves nothing behind', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    const files = () => {
        const dir = path.join(DATA_DIR, 'assets');
        return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
    };

    beforeAll(async () => {
        server = await createServer({ logger: false, dataDir: DATA_DIR });
        await server.listen({ port: 0 });
        request = supertest(server.server);
    });

    afterAll(async () => {
        await server.close();
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
    });

    const send = (method: 'put' | 'post', url: string, size: number) =>
        request[method](url).attach('file', Buffer.alloc(size, 1), { filename: 'scan.png', contentType: 'image/png' });

    it('for a story, a person, an event and the gallery', async () => {
        await expect.poll(async () => (await request.get(PERSON)).status, { timeout: 10_000 }).toBe(200);
        const created = await request.post('/api/stories').send({ title: 'test-limit', content: 'Text' });
        const story = `/api/stories/${created.body.id}`;
        const version = (await request.get(PERSON)).body._version;
        for (const [method, url] of [
            ['put', `${story}/media`],
            ['put', `${PERSON}/media`],
            ['put', `${PERSON}/events/fixture-birth-event/media`],
            ['post', '/api/assets/upload'],
        ] as const) {
            const res = await send(method, url, LIMIT + 1);
            expect(res.status, url).toBe(413);
            expect(files(), url).toEqual([]);
        }
        expect((await request.get(story)).body.metadata.assets).toEqual([]);
        expect((await request.get(PERSON)).body._version).toBe(version);
    });

    it('but one just under the limit is kept whole', async () => {
        const res = await send('post', '/api/assets/upload', LIMIT - 1);
        expect(res.status).toBe(200);
        expect(files()).toEqual(['scan.png']);
        expect(fs.statSync(path.join(DATA_DIR, 'assets', 'scan.png')).size).toBe(LIMIT - 1);
    });
});
