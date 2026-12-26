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

    const send = (url: string, size: number) =>
        request.put(url).attach('file', Buffer.alloc(size, 1), { filename: 'scan.png', contentType: 'image/png' });

    it('for a story, a person and an event', async () => {
        await expect.poll(async () => (await request.get(PERSON)).status, { timeout: 10_000 }).toBe(200);
        const created = await request.post('/api/stories').send({ title: 'test-limit', content: 'Text' });
        const story = `/api/stories/${created.body.id}`;
        const version = (await request.get(PERSON)).body._version;
        for (const url of [`${story}/media`, `${PERSON}/media`, `${PERSON}/events/fixture-birth-event/media`]) {
            const res = await send(url, LIMIT + 1);
            expect(res.status, url).toBe(413);
            expect(res.body.code, url).toBe('FILE_TOO_LARGE');
            expect(files(), url).toEqual([]);
        }
        expect((await request.get(story)).body.metadata.assets).toEqual([]);
        // Too much text is told apart from a file, by the code the client's message goes by
        // (Injected: over a socket the answer can come, and the connection close, while still sending)
        const text = await server.inject({ method: 'PUT', url: story, payload: { content: 'x'.repeat(1024 * 1024) } });
        expect([text.statusCode, text.json().code]).toEqual([413, 'FST_ERR_CTP_BODY_TOO_LARGE']);
        expect((await request.get(PERSON)).body._version).toBe(version);
    });

    it('in the gallery it is named, and the other files in the request are kept whole', async () => {
        const png = { contentType: 'image/png' };
        const res = await request.post('/api/assets/upload')
            .attach('files', Buffer.alloc(LIMIT - 1, 1), { filename: 'under.png', ...png })
            .attach('files', Buffer.alloc(LIMIT + 1_000_000, 1), { filename: 'over.png', ...png })
            .attach('files', Buffer.alloc(10, 1), { filename: 'after.png', ...png });
        expect(res.status).toBe(200);
        expect(res.body.uploaded.map((u: { filename: string }) => u.filename)).toEqual(['under.png', 'after.png']);
        expect(res.body.rejected).toEqual([{ originalName: 'over.png', reason: 'Larger than 50 MB' }]);
        expect(files()).toEqual(['after.png', 'under.png']);
        expect(fs.statSync(path.join(DATA_DIR, 'assets', 'under.png')).size).toBe(LIMIT - 1);
    });
});
