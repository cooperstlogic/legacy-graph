import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import { createServer } from '../../src/server';
import supertest from 'supertest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { loadYaml } from '../../src/core/yaml';
import type { AppInstance } from '../../src/api/types';
import { writePersonFile } from '../../src/api/versioning';
import type { Person } from '../../src/schemas/PersonSchema';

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

    async function restartServer() {
        await server.close();
        server = await createServer({ logger: false, dataDir });
        await server.listen({ port: 0 });
        const address = server.server.address();
        const port = typeof address === 'object' && address !== null ? address.port : 3000;
        request = supertest(`http://localhost:${port}`);
    }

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

    // Hydration already upgrades the version; this guards the PUT write path for legacy files
    // (heavy fields read back from the old file, version written as 5.1).
    it('rewrites a hand-written 5.0 file as 5.1 and keeps its notebook', async () => {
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
        await restartServer();

        await request.put(`/api/people/${id}`).send({ sex: 'U' }).expect(200);
        const onDisk = readFile(id);
        expect(onDisk.version).toBe('5.1');
        expect(onDisk.sex).toBe('U');
        expect(onDisk.scrapbook_md).toBe('Legacy notes');
    });

    it('ignores _gedcom in the body (import data is not editable)', async () => {
        const id = await createPerson();

        const put = await request.put(`/api/people/${id}`)
            .send({ tags: ['y'], _gedcom: { injected: { deep: 'payload' } } })
            .expect(200);
        expect(put.body._gedcom).toEqual({ xref: '@I1@' });

        const onDisk = readFile(id);
        expect(onDisk._gedcom).toEqual({ xref: '@I1@' });
        expect(onDisk.tags).toEqual(['y']);
    });

    describe('when the person file cannot be read', () => {
        async function corrupt(id: string) {
            const file = path.join(dataDir, 'people', `${id}.yaml`);
            const corrupted = 'names: [unclosed\n';
            fs.writeFileSync(file, corrupted);
            return { file, corrupted };
        }

        it('refuses a PUT instead of overwriting the notebook', async () => {
            const id = await createPerson();
            const { file, corrupted } = await corrupt(id);

            const put = await request.put(`/api/people/${id}`).send({ sex: 'U' });
            expect(put.status).toBe(409);
            expect(put.body.code).toBe('PERSON_FILE_UNREADABLE');
            expect(fs.readFileSync(file, 'utf8')).toBe(corrupted);
        });

        it('refuses other person writes too', async () => {
            const id = await createPerson();
            fs.mkdirSync(path.join(dataDir, 'assets'), { recursive: true });
            fs.writeFileSync(path.join(dataDir, 'assets', 'photo.jpg'), 'x');
            const { file, corrupted } = await corrupt(id);

            const link = await request.post(`/api/people/${id}/assets/link`).send({ filename: 'photo.jpg' });
            expect(link.status).toBe(409);
            expect(link.body.code).toBe('PERSON_FILE_UNREADABLE');
            expect(fs.readFileSync(file, 'utf8')).toBe(corrupted);
        });
    });
});

/** Every person write goes through writePersonFile, which writes the schema-parsed person. */
describe('writePersonFile', () => {
    let server: FastifyInstance;
    let dataDir: string;

    beforeEach(async () => {
        dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'write-person-test-')));
        fs.mkdirSync(path.join(dataDir, 'people'), { recursive: true });
        server = await createServer({ logger: false, dataDir });
        await server.ready();
    });

    afterEach(async () => {
        await server.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
    });

    it('writes the parsed person: unknown fields dropped, defaults filled', async () => {
        const services = (server as AppInstance).appServices;
        const id = 'N_ada-writer-1900-x-abcdefgh';
        const now = new Date().toISOString();
        const unparsed = {
            version: '5.0',
            id,
            created: now,
            last_modified: now,
            names: [{ first: 'Ada', last: 'Writer', stray: 1 }],
            sex: 'F',
            relationships: { parents: [] },
            events: [{ type: 'birth', location: 'Paris' }],
            evil_field: 'x',
        } as unknown as Person;
        services.graphEngine.getGraph().addNode(id, { type: 'person', data: {} });

        await services.editCoordinator.runExclusive(`people/${id}.yaml`, () =>
            writePersonFile(services, id, null, unparsed, null));

        const onDisk = loadYaml(fs.readFileSync(path.join(dataDir, 'people', `${id}.yaml`), 'utf8')) as Record<string, unknown>;
        expect(onDisk).not.toHaveProperty('evil_field');
        expect(onDisk.version).toBe('5.1');
        expect((onDisk.names as Record<string, unknown>[])[0]).not.toHaveProperty('stray');
        const event = (onDisk.events as Record<string, unknown>[])[0];
        expect(typeof event.id).toBe('string');
        expect(event.location).toEqual({ name: 'Paris' });
    });

    it('rejects an invalid person without writing', async () => {
        const services = (server as AppInstance).appServices;
        const id = 'N_bad-person-1900-x-abcdefgh';
        services.graphEngine.getGraph().addNode(id, { type: 'person', data: {} });

        await expect(writePersonFile(services, id, null, { id } as unknown as Person, null)).rejects.toThrow();
        expect(fs.existsSync(path.join(dataDir, 'people', `${id}.yaml`))).toBe(false);
    });
});
