import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import { createServer } from '../../src/server';
import supertest from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { loadYaml } from '../../src/core/yaml';

/**
 * PUT /api/people/:id writes the schema-validated person (§5.2): fields the
 * schema does not know are dropped instead of reaching the YAML file.
 */
describe('PUT /api/people/:id writes validated data', () => {
    let server: FastifyInstance;
    let request: ReturnType<typeof supertest>;
    let dataDir: string;

    beforeEach(async () => {
        dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'person-put-test-')));
        fs.mkdirSync(path.join(dataDir, 'people'), { recursive: true });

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

    const readFile = (id: string) =>
        loadYaml(fs.readFileSync(path.join(dataDir, 'people', `${id}.yaml`), 'utf8')) as Record<string, unknown>;

    async function createPerson() {
        const res = await request.post('/api/people').send({
            names: [{ first: 'Ada', last: 'Notebook', primary: true }],
            sex: 'F',
            scrapbook_md: 'Notes',
            _gedcom: { xref: '@I1@' },
        });
        expect(res.status).toBe(201);
        return res.body.id as string;
    }

    it('does not persist unknown top-level or nested fields', async () => {
        const id = await createPerson();

        const put = await request.put(`/api/people/${id}`).send({
            names: [{ first: 'Ada', last: 'Renamed', primary: true, injected: 'x' }],
            events: [{ type: 'birth', date: '1900', location: 'Paris', bogus: true }],
            evil_field: 'should not be stored',
        });
        expect(put.status).toBe(200);
        expect(put.body).not.toHaveProperty('evil_field');

        const onDisk = readFile(id);
        expect(onDisk).not.toHaveProperty('evil_field');
        const names = onDisk.names as Record<string, unknown>[];
        expect(names[0]).not.toHaveProperty('injected');
        expect(names[0].last).toBe('Renamed');
        const events = onDisk.events as Record<string, unknown>[];
        expect(events[0]).not.toHaveProperty('bogus');
        // Parsed form: string location coerced to a Place, defaults filled
        expect(events[0].location).toEqual({ name: 'Paris' });
        expect(typeof events[0].id).toBe('string');

        const get = await request.get(`/api/people/${id}`).expect(200);
        expect(get.body).not.toHaveProperty('evil_field');
    });

    it('keeps heavy fields, schema version and schema field order', async () => {
        const id = await createPerson();

        await request.put(`/api/people/${id}`).send({ tags: ['x'] }).expect(200);

        const onDisk = readFile(id);
        expect(onDisk.version).toBe('5.1');
        expect(onDisk.scrapbook_md).toBe('Notes');
        expect(onDisk._gedcom).toEqual({ xref: '@I1@' });
        expect(onDisk.tags).toEqual(['x']);
        expect(Object.keys(onDisk)).toEqual([
            'version', 'id', 'created', 'last_modified', 'names', 'sex', 'tags',
            'relationships', 'events', 'assets', 'scrapbook_md', '_gedcom',
        ]);
    });

    it('upgrades a hand-written 5.0 file to 5.1 on PUT', async () => {
        const id = 'N_old-timer-1850-x-abcdefgh';
        fs.writeFileSync(path.join(dataDir, 'people', `${id}.yaml`), [
            'version: "5.0"',
            `id: ${id}`,
            'created: "2020-01-01T00:00:00.000Z"',
            'last_modified: "2020-01-01T00:00:00.000Z"',
            'names:',
            '  - first: Old',
            '    last: Timer',
            'sex: M',
            'relationships:',
            '  parents: []',
            'scrapbook_md: Legacy notes',
            '',
        ].join('\n'));
        // Restart so hydration picks the file up
        await server.close();
        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);

        await request.put(`/api/people/${id}`).send({ sex: 'U' }).expect(200);
        const onDisk = readFile(id);
        expect(onDisk.version).toBe('5.1');
        expect(onDisk.sex).toBe('U');
        expect(onDisk.scrapbook_md).toBe('Legacy notes');
    });
});
