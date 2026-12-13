// tests/api/SelfHosting.test.ts
//
// Running LegacyGraph as one self-hosted server (e.g. in Docker behind a tunnel):
// the backend serves the built client, refuses to be exposed without a login,
// rejects cross-origin requests by default, and tells the client whether it needs
// to sign in.
import { describe, it, expect, afterEach } from 'vitest';
import { FastifyInstance } from 'fastify';
import { createServer, isLoopbackHost, parseCorsOrigins, type ServerConfig } from '../../src/server';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import bcrypt from 'bcryptjs';
import * as yaml from 'js-yaml';
import { issueToken } from '../../src/api/middleware/auth';
import type { AppInstance } from '../../src/api/types';

const JWT_SECRET = 'self-hosting-test-secret-at-least-32-characters';
const INDEX_HTML = '<!doctype html><html><body><div id="root"></div></body></html>';

describe('Self-hosted server', () => {
    let server: FastifyInstance | undefined;
    let lastDataDir = '';
    const tempDirs: string[] = [];

    async function tempDir(prefix: string) {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
        tempDirs.push(dir);
        return dir;
    }

    async function makeClientDist() {
        const dist = await tempDir('client-dist-');
        await fs.writeFile(path.join(dist, 'index.html'), INDEX_HTML);
        await fs.mkdir(path.join(dist, 'static'));
        await fs.writeFile(path.join(dist, 'static', 'app-abc123.js'), 'console.log("app")');
        await fs.writeFile(path.join(dist, 'lg.svg'), '<svg/>');
        return dist;
    }

    async function start(options: { auth?: boolean } & Partial<ServerConfig> = {}) {
        const { auth, ...config } = options;
        const dataDir = await tempDir('self-hosting-test-');
        for (const dir of ['people', 'stories', 'assets', '_meta']) {
            await fs.mkdir(path.join(dataDir, dir), { recursive: true });
        }
        await fs.writeFile(path.join(dataDir, 'assets', 'photo.txt'), 'photo');
        if (auth) {
            await fs.writeFile(path.join(dataDir, '_meta', 'auth.yaml'), yaml.dump({
                jwt_secret: JWT_SECRET,
                users: [{ username: 'alice', password_hash: bcrypt.hashSync('pw', 4) }],
            }));
        }
        lastDataDir = dataDir;
        server = await createServer({ logger: false, dataDir, ...config });
        return server;
    }

    const aliceCookie = () => ({ token: issueToken((server as AppInstance).appServices.authStore!.config, 'alice') });

    afterEach(async () => {
        await server?.close();
        server = undefined;
        for (const dir of tempDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
    });

    describe('serving the built client (clientDist)', () => {
        it('serves index.html at /', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/' });
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-type']).toMatch(/text\/html/);
            expect(res.body).toBe(INDEX_HTML);
        });

        it('falls back to index.html for client-side routes, uncached', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/people/N_ada-lovelace-1815?tab=notes' });
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe(INDEX_HTML);
            expect(res.headers['cache-control']).toBe('no-cache');
        });

        it('serves hashed build files with a long immutable cache', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/static/app-abc123.js' });
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe('console.log("app")');
            expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        });

        it('serves other public files', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/lg.svg' });
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe('<svg/>');
        });

        it('keeps unknown API routes as JSON 404s', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/api/does-not-exist' });
            expect(res.statusCode).toBe(404);
            expect(res.headers['content-type']).toMatch(/application\/json/);
        });

        it('still serves data assets under /assets/', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/assets/photo.txt' });
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe('photo');
        });

        it('does not fall back for a missing build file', async () => {
            const s = await start({ clientDist: await makeClientDist() });
            const res = await s.inject({ method: 'GET', url: '/static/missing.js' });
            expect(res.statusCode).toBe(404);
        });

        it('does not serve the client when clientDist is unset', async () => {
            const s = await start();
            expect((await s.inject({ method: 'GET', url: '/' })).statusCode).toBe(404);
        });

        it('rejects a clientDist without index.html', async () => {
            const empty = await tempDir('client-dist-empty-');
            await expect(start({ clientDist: empty })).rejects.toThrow(/index\.html/);
        });

        it('serves the app shell without a login, but not the API or assets', async () => {
            const s = await start({ auth: true, clientDist: await makeClientDist() });
            expect((await s.inject({ method: 'GET', url: '/' })).statusCode).toBe(200);
            expect((await s.inject({ method: 'GET', url: '/people' })).statusCode).toBe(200);
            expect((await s.inject({ method: 'GET', url: '/static/app-abc123.js' })).statusCode).toBe(200);
            expect((await s.inject({ method: 'GET', url: '/api/people' })).statusCode).toBe(401);
            expect((await s.inject({ method: 'GET', url: '/assets/photo.txt' })).statusCode).toBe(401);
            const authed = await s.inject({ method: 'GET', url: '/assets/photo.txt', cookies: aliceCookie() });
            expect(authed.statusCode).toBe(200);
        });

        it('cannot reach the API or assets around the login with an encoded or odd path', async () => {
            const s = await start({ auth: true, clientDist: await makeClientDist() });
            for (const url of ['/%61pi/people', '/%61pi/people/', '/api/%70eople', '/%61ssets/photo.txt',
                '/x/../api/people', '/./api/people', '//api/people', '/api%2Fpeople', '/assets%2Fphoto.txt']) {
                const res = await s.inject({ method: 'GET', url });
                expect(res.body, url).not.toContain('"people"');
                expect(res.body, url).not.toBe('photo');
                expect([401, 404, 200], url).toContain(res.statusCode);
                if (res.statusCode === 200) expect(res.body, url).toBe(INDEX_HTML);
            }
        });

        it('rate-limits API requests made through an encoded path', async () => {
            const s = await start({ rateLimit: { max: 2, timeWindow: '1 minute' } });
            const codes = [];
            for (let i = 0; i < 3; i++) codes.push((await s.inject({ method: 'GET', url: '/%61pi/people' })).statusCode);
            expect(codes).toEqual([200, 200, 429]);
        });

        it('serves the app shell while the graph is still loading', async () => {
            const s = await start({ clientDist: await makeClientDist(), awaitHydration: false });
            const res = await s.inject({ method: 'GET', url: '/people' });
            expect(res.statusCode).toBe(200);
            expect(res.body).toBe(INDEX_HTML);
        });
    });

    describe('exposure (host)', () => {
        it('recognises loopback hosts', () => {
            for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]']) {
                expect(isLoopbackHost(host), host).toBe(true);
            }
            for (const host of ['0.0.0.0', '::', '192.168.1.10', 'example.com', '']) {
                expect(isLoopbackHost(host), host).toBe(false);
            }
        });

        it('refuses to start on a non-loopback host without a login', async () => {
            await expect(start({ host: '0.0.0.0' })).rejects.toThrow(/auth\.yaml|ALLOW_UNAUTHENTICATED/);
        });

        it('starts on a non-loopback host when auth is configured', async () => {
            const s = await start({ host: '0.0.0.0', auth: true });
            expect((await s.inject({ method: 'GET', url: '/api/people' })).statusCode).toBe(401);
        });

        it('starts on a non-loopback host without a login when explicitly allowed', async () => {
            const s = await start({ host: '0.0.0.0', allowUnauthenticated: true });
            expect((await s.inject({ method: 'GET', url: '/api/people' })).statusCode).toBe(200);
        });

        it('starts on loopback without a login', async () => {
            const s = await start({ host: 'localhost' });
            expect((await s.inject({ method: 'GET', url: '/api/people' })).statusCode).toBe(200);
        });
    });

    describe('CORS', () => {
        const preflight = (s: FastifyInstance, origin: string) => s.inject({
            method: 'OPTIONS',
            url: '/api/people/x',
            headers: { origin, 'access-control-request-method': 'DELETE' },
        });

        it('parses CORS_ORIGINS', () => {
            expect(parseCorsOrigins(undefined)).toEqual([]);
            expect(parseCorsOrigins(' ')).toEqual([]);
            expect(parseCorsOrigins('https://a.example, https://b.example')).toEqual(['https://a.example', 'https://b.example']);
        });

        it('does not approve cross-origin requests by default', async () => {
            const s = await start();
            const res = await preflight(s, 'https://evil.example');
            expect(res.headers['access-control-allow-origin']).toBeUndefined();
            const get = await s.inject({ method: 'GET', url: '/api/people', headers: { origin: 'https://evil.example' } });
            expect(get.headers['access-control-allow-origin']).toBeUndefined();
        });

        it('approves only allowlisted origins', async () => {
            const s = await start({ corsOrigins: ['https://family.example'] });
            const ok = await preflight(s, 'https://family.example');
            expect(ok.headers['access-control-allow-origin']).toBe('https://family.example');
            expect(ok.headers['access-control-allow-credentials']).toBe('true');
            const bad = await preflight(s, 'https://evil.example');
            expect(bad.headers['access-control-allow-origin']).toBeUndefined();
        });
    });

    describe('session cookie', () => {
        const login = (s: FastifyInstance, headers: Record<string, string> = {}) => s.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: { username: 'alice', password: 'pw' },
            headers,
        });

        it('is not Secure over plain HTTP', async () => {
            const s = await start({ auth: true });
            const res = await login(s);
            expect(res.statusCode).toBe(200);
            expect(String(res.headers['set-cookie'])).not.toMatch(/Secure/);
        });

        it('is Secure when a trusted proxy says the request was HTTPS', async () => {
            const s = await start({ auth: true, trustProxy: '127.0.0.1' });
            const res = await login(s, { 'x-forwarded-proto': 'https' });
            expect(res.statusCode).toBe(200);
            expect(String(res.headers['set-cookie'])).toMatch(/Secure/);
        });

        it('ignores X-Forwarded-Proto from an untrusted client', async () => {
            const s = await start({ auth: true });
            const res = await login(s, { 'x-forwarded-proto': 'https' });
            expect(String(res.headers['set-cookie'])).not.toMatch(/Secure/);
        });
    });

    describe('GET /api/auth/session', () => {
        it('reports auth disabled', async () => {
            const s = await start();
            const res = await s.inject({ method: 'GET', url: '/api/auth/session' });
            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ authEnabled: false, username: null, role: 'admin', guestAccess: false, sessionExpired: false });
        });

        it('reports signed out without a cookie', async () => {
            const s = await start({ auth: true });
            const res = await s.inject({ method: 'GET', url: '/api/auth/session' });
            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ authEnabled: true, username: null, role: null, guestAccess: false, sessionExpired: false });
        });

        it('reports signed out with an invalid cookie', async () => {
            const s = await start({ auth: true });
            const res = await s.inject({ method: 'GET', url: '/api/auth/session', cookies: { token: 'garbage' } });
            expect(res.statusCode).toBe(200);
            expect(res.json()).toEqual({ authEnabled: true, username: null, role: null, guestAccess: false, sessionExpired: true });
        });

        it('reports the signed-in user', async () => {
            const s = await start({ auth: true });
            const res = await s.inject({ method: 'GET', url: '/api/auth/session', cookies: aliceCookie() });
            expect(res.json()).toEqual({ authEnabled: true, username: 'alice', role: 'admin', guestAccess: false, sessionExpired: false });
        });

        it('answers while the graph is still loading', async () => {
            const s = await start({ auth: true, awaitHydration: false });
            const res = await s.inject({ method: 'GET', url: '/api/auth/session' });
            expect(res.statusCode).toBe(200);
        });

        it('cannot be used to skip auth on other routes by prefix', async () => {
            const s = await start({ auth: true });
            const res = await s.inject({ method: 'GET', url: '/api/auth/session/../../people' });
            expect(res.statusCode).not.toBe(200);
        });
    });

    // Stored XSS (SPECIFICATION.md §7.3 Content Safety): files under /assets/ are
    // uploaded by any editor and served from the app's own origin, so one that holds
    // script (an SVG, or an HTML file dropped into the data folder) must not run
    // with another user's session when opened directly.
    describe('security headers', () => {
        async function startWithAssets() {
            const s = await start({ clientDist: await makeClientDist() });
            const assetsDir = path.join(lastDataDir, 'assets');
            await fs.writeFile(path.join(assetsDir, 'evil.svg'),
                '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
            await fs.writeFile(path.join(assetsDir, 'evil.html'), '<script>alert(1)</script>');
            await fs.writeFile(path.join(assetsDir, 'doc.pdf'), '%PDF-1.4');
            return s;
        }

        it('sends nosniff on the API, the app shell and assets', async () => {
            const s = await startWithAssets();
            for (const url of ['/api/system/status', '/', '/people', '/static/app-abc123.js', '/assets/photo.txt', '/assets/evil.svg']) {
                const res = await s.inject({ method: 'GET', url });
                expect(res.headers['x-content-type-options'], url).toBe('nosniff');
            }
        });

        it('sandboxes assets so script in them cannot run on the app origin', async () => {
            const s = await startWithAssets();
            for (const url of ['/assets/evil.svg', '/assets/evil.html', '/assets/photo.txt']) {
                const res = await s.inject({ method: 'GET', url });
                expect(res.statusCode, url).toBe(200);
                const csp = String(res.headers['content-security-policy'] ?? '');
                expect(csp, url).toMatch(/(^|;)\s*sandbox\s*(;|$)/);
                expect(csp, url).toMatch(/script-src 'none'/);
            }
        });

        it('leaves PDFs unsandboxed so the browser viewer works', async () => {
            const s = await startWithAssets();
            const res = await s.inject({ method: 'GET', url: '/assets/doc.pdf' });
            expect(res.statusCode).toBe(200);
            expect(res.headers['content-security-policy']).toBeUndefined();
        });
    });

    // A new install points DATA_DIR (or the Docker bind mount) at an empty folder (§7.4).
    describe('an empty data folder', () => {
        async function startEmpty() {
            const dataDir = await tempDir('empty-data-');
            lastDataDir = dataDir;
            server = await createServer({ logger: false, dataDir });
            return server as AppInstance;
        }

        it('commits the first edit to a new git repository on main', async () => {
            const s = await startEmpty();

            const res = await s.inject({
                method: 'POST', url: '/api/people',
                payload: { names: [{ first: 'Ada', last: 'First' }], sex: 'F' },
            });
            expect(res.statusCode).toBe(201);
            await s.appServices.txManager.flush();

            const fsSync = await import('fs');
            const git = (await import('isomorphic-git')).default;
            expect(await git.currentBranch({ fs: fsSync, dir: lastDataDir })).toBe('main');
            const log = await git.log({ fs: fsSync, dir: lastDataDir });
            expect(log).toHaveLength(1);
            expect(log[0].commit.message).toContain('Ada First');
        });

        it('picks up a person file added by hand', async () => {
            const s = await startEmpty();

            await fs.writeFile(path.join(lastDataDir, 'people', 'N_hand-made.yaml'), yaml.dump({
                version: '5.1', id: 'N_hand-made',
                created: '2026-01-01T00:00:00Z', last_modified: '2026-01-01T00:00:00Z',
                names: [{ first: 'Hand', last: 'Made' }], sex: 'U',
                relationships: { parents: [] }, events: [], assets: [],
            }));

            await expect.poll(async () => (await s.inject({ method: 'GET', url: '/api/people/N_hand-made' })).statusCode,
                { timeout: 5000 }).toBe(200);
        });
    });
});
