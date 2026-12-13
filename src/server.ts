import Fastify, { FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import cookie from '@fastify/cookie';
import compress from '@fastify/compress';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import * as path from 'path';
import * as fs from 'fs/promises';
import { GraphEngine } from './core/GraphEngine';
import { EditCoordinator } from './core/EditCoordinator';
import { TransactionManager, gitIdentity } from './core/TransactionManager';
import { GeocodingService } from './core/GeocodingService';
import { JobManager } from './core/JobManager';
import { registerAuthGuard, routeKind } from './api/middleware/auth';
import { AuthStore } from './core/AuthStore';
import { commitAuthGitignore } from './core/authGitignore';
import { prepareDataDir } from './core/dataDir';
import { registerRoleGuard } from './api/middleware/roles';
import { runWithWriteContext } from './core/writeContext';
import { isGuest, guestPrivacyView } from './core/privacy';
import { systemRoutes } from './api/routes/system';
import { authRoutes } from './api/routes/auth';
import { usersRoutes } from './api/routes/users';
import { searchRoutes } from './api/routes/search';
import { peopleRoutes } from './api/routes/people';
import { gedcomRoutes } from './api/routes/gedcom';
import { storiesRoutes } from './api/routes/stories';
import { assetsRoutes } from './api/routes/assets';
import { geocodingRoutes } from './api/routes/geocoding';
import { mapRoutes } from './api/routes/map';
import type { AppServices } from './api/types';

export interface ServerConfig {
    logger?: boolean;
    dataDir: string;
    port?: number;
    /** If false, createServer returns immediately while hydration runs in background (503 until ready).
     *  Defaults to true for backward compatibility (server blocks until graph is hydrated). */
    awaitHydration?: boolean;
    /** Path to GeoNames SQLite database. Falls back to GEONAMES_DB env var or ~/.legacy-graph/geonames.db */
    geonamesDb?: string;
    /** Per-client API rate limit (default 600 requests per minute). */
    rateLimit?: { max: number; timeWindow: string | number };
    /** Fastify `trustProxy`: set when behind a reverse proxy so `request.ip` is the real client. */
    trustProxy?: FastifyServerOptions['trustProxy'];
    /** Address the server will listen on. A non-loopback host requires `_meta/auth.yaml`
     *  unless `allowUnauthenticated` is set; createServer throws otherwise. */
    host?: string;
    /** Opt out of the login requirement on a non-loopback host (e.g. another gate such as
     *  Cloudflare Access is in front). */
    allowUnauthenticated?: boolean;
    /** Origins allowed to make cross-origin API requests. Default: none (same-origin only). */
    corsOrigins?: string[];
    /** Directory of the built client (`client/dist`). When set, the server serves the app
     *  itself: build files, and index.html for any other non-API GET. */
    clientDist?: string;
    /** Quiet period before queued writes are committed to git (default 5000 ms). */
    commitDebounceMs?: number;
    /** Start a git repository in the data folder when it has none (default true, §7.4). */
    initRepo?: boolean;
}

/** Content-Security-Policy for user files served under /assets/ (see setHeaders). */
export const ASSET_CSP = "sandbox; script-src 'none'; object-src 'none'";

export const DEFAULT_RATE_LIMIT = { max: 600, timeWindow: '1 minute' } as const;

/**
 * Parse the TRUST_PROXY env var: "true", "false", or the proxy's comma-separated
 * addresses/CIDRs (recommended). Hop counts are rejected: Fastify fails closed on a
 * numeric trustProxy (it can't verify the peer is the proxy), so rate limits would
 * silently key every client by the proxy's IP.
 */
export function parseTrustProxy(value: string | undefined): ServerConfig['trustProxy'] {
    if (value === undefined || value.trim() === '') return undefined;
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (/^\d+$/.test(value.trim())) {
        throw new Error(
            `TRUST_PROXY=${value}: a hop count is not supported. Set it to your proxy's address `
            + `or CIDR (e.g. TRUST_PROXY=10.0.0.5 or 172.16.0.0/12), comma-separated for several.`
        );
    }
    return value;
}

/** True for hosts that only accept connections from this machine. */
export function isLoopbackHost(host: string): boolean {
    const h = host.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
    return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Parse the CORS_ORIGINS env var: comma-separated origins. */
export function parseCorsOrigins(value: string | undefined): string[] {
    if (!value) return [];
    return value.split(',').map(o => o.trim()).filter(Boolean);
}

/** `COMMIT_DEBOUNCE_MS`: a non-negative integer of milliseconds, or undefined for the default. */
export function parseCommitDebounceMs(value: string | undefined): number | undefined {
    if (value === undefined || !value.trim()) return undefined;
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) {
        throw new Error(`COMMIT_DEBOUNCE_MS must be a non-negative integer of milliseconds, got "${value}"`);
    }
    return Number(trimmed);
}

/** Paths served to the browser as the app itself rather than through the API. */
function isAppShellPath(url: string): boolean {
    return !url.startsWith('/api/') && url !== '/api' && !url.startsWith('/assets/');
}

export async function createServer(config: ServerConfig): Promise<FastifyInstance> {
    // Typed up front: an inline union-typed trustProxy steers inference to the HTTP/2 overload
    const options: FastifyServerOptions = {
        logger: config.logger ?? true,
        trustProxy: config.trustProxy ?? false,
    };
    const server = Fastify(options);
    if (config.trustProxy === true) {
        console.warn(
            '[Server] TRUST_PROXY=true trusts X-Forwarded-For from any client, so clients can spoof '
            + 'their IP and evade per-IP rate limits. Set TRUST_PROXY to your proxy\'s address instead, '
            + 'unless the proxy overwrites (not appends to) X-Forwarded-For and is the only way in.'
        );
    }

    // Never let a browser second-guess a declared content type (e.g. run an
    // uploaded text file as script).
    server.addHook('onRequest', async (_request, reply) => {
        reply.header('X-Content-Type-Options', 'nosniff');
    });

    // Same-origin only unless origins are allowlisted: an open CORS policy would let any
    // site a user visits send PUT/DELETE requests to their tree.
    const corsOrigins = config.corsOrigins ?? [];
    if (corsOrigins.length > 0) {
        await server.register(cors, {
            origin: corsOrigins,
            credentials: true,
            // Optimistic concurrency (§5.5): let allowlisted origins read the versions
            exposedHeaders: ['ETag', 'X-Previous-Version'],
        });
    }
    await server.register(multipart, { limits: { fileSize: 50 * 1024 * 1024 } });
    await server.register(cookie);
    await server.register(compress, { global: true, encodings: ['br', 'gzip'] });
    // Applies to every route registered after this. Keyed per user when authenticated
    // (the auth guard's onRequest hook runs before the route-level limiter), else per IP,
    // so users sharing an office NAT or a reverse proxy don't share a bucket.
    // Static assets are exempt: a thumbnail grid fetches dozens at once.
    await server.register(rateLimit, {
        ...(config.rateLimit ?? DEFAULT_RATE_LIMIT),
        keyGenerator: (request) => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- set by the auth guard
            const username = (request as any).user?.username as string | undefined;
            return username ? `user:${username}` : `ip:${request.ip}`;
        },
        allowList: (request) => routeKind(request) !== 'api',
        errorResponseBuilder: (_request, context) => ({
            statusCode: context.statusCode,
            error: `Too many requests, retry in ${context.after}`,
            code: 'RATE_LIMITED',
        }),
    });

    const authStore = await AuthStore.load(config.dataDir);
    if (!authStore && config.host !== undefined && !isLoopbackHost(config.host) && !config.allowUnauthenticated) {
        throw new Error(
            `Refusing to listen on ${config.host} without a login: anyone who can reach it could edit `
            + `or delete the whole tree. Add a user (npm run auth:add-user -- <username>, which creates `
            + `_meta/auth.yaml), listen on localhost (HOST=localhost), or set ALLOW_UNAUTHENTICATED=true `
            + `if something else (such as Cloudflare Access) already restricts who can reach it.`
        );
    }
    const indexHtml = config.clientDist ? await readIndexHtml(config.clientDist) : undefined;
    // A new install's data folder may be empty: create people/, stories/, assets/, _meta/
    // and a git repository before the watcher, /assets/ or a commit needs them (§7.4).
    await prepareDataDir(config.dataDir, { initRepo: config.initRepo });

    // Who is writing, for git commit authors: opened before the auth guard, which fills
    // in the username (SPECIFICATION.md §7.1 Commit Author). It also records the repository
    // epoch, so a request that started before a full restore cannot write after it (§7.2).
    server.addHook('onRequest', (_request, _reply, done) => {
        runWithWriteContext({ username: null, repoEpoch: txManager.repoEpoch }, done);
    });

    if (authStore) {
        registerAuthGuard(server, authStore);
        registerRoleGuard(server, authStore);
        // A guest may not fetch a file linked to a private person or story (§6.14)
        server.addHook('onRequest', async (request, reply) => {
            if (!isGuest(request) || routeKind(request) !== 'assets') return;
            const file = (request.params as { '*'?: string })['*'] ?? '';
            if (guestPrivacyView(graphEngine).files.has(file)) {
                return reply.status(404).send({ error: 'Not found', code: 'NOT_FOUND' });
            }
        });
        console.log('[Server] Authentication enabled');
    } else {
        console.log('[Server] No auth config found — authentication disabled');
    }

    const graphEngine = new GraphEngine(config.dataDir);

    const hydrationPromise = graphEngine.hydrateInBackground().then(async () => {
        console.log('[Server] GraphEngine hydrated successfully');
        await graphEngine.startWatcher();
    }).catch(error => {
        console.error('[Server] Failed to hydrate GraphEngine:', error);
    });

    if (config.awaitHydration !== false) {
        await hydrationPromise;
    }

    const txManager = new TransactionManager(config.dataDir, {
        debounceMs: config.commitDebounceMs,
        onFileWritten: (absolutePath: string) => {
            graphEngine.registerSelfWrite(absolutePath);
        },
        authorIdentity: (username) => gitIdentity(username, authStore?.findUser(username)?.email),
    });

    // Commit the .gitignore line that keeps auth.yaml (password hashes) out of git: the CLI
    // that adds it cannot commit without racing the server (SPECIFICATION.md §7.3).
    try {
        await commitAuthGitignore(config.dataDir, txManager);
    } catch (err) {
        console.error('[Server] Could not commit .gitignore for _meta/auth.yaml:', err instanceof Error ? err.message : err);
    }

    const geocodingService = new GeocodingService(config.dataDir, {
        dbPath: config.geonamesDb,
    });

    const jobManager = new JobManager();

    // Decorate server with services so route plugins can access them
    const editCoordinator = new EditCoordinator();
    const appServices: AppServices = { graphEngine, txManager, authStore, dataDir: config.dataDir, geocodingService, jobManager, editCoordinator };
    server.decorate('appServices', appServices);

    // 503 Loading Gate (spec 2.3C)
    server.addHook('onRequest', async (request, reply) => {
        if (graphEngine.hydrationState !== 'ready') {
            const kind = routeKind(request);
            if (kind === 'app') return; // the app shell shows hydration progress itself
            const pattern = request.routeOptions?.url;
            if (pattern === '/api/system/status' ||
                // Git status and Commit Now stay available while the graph rebuilds (§7.2)
                pattern === '/api/system/git-status' ||
                pattern === '/api/system/commit' ||
                pattern === '/api/auth/session' ||
                pattern === '/api/system/hydration/stream' ||
                pattern === '/api/auth/login' ||
                pattern === '/api/auth/logout') {
                return;
            }
            return reply.status(503).send({
                error: 'Graph is loading',
                code: 'HYDRATION_IN_PROGRESS'
            });
        }
    });

    server.addHook('onClose', async () => {
        await graphEngine.close();
        await txManager.destroy();
    });

    // Register route plugins
    await server.register(systemRoutes);
    await server.register(authRoutes);
    await server.register(usersRoutes);
    await server.register(searchRoutes);
    await server.register(peopleRoutes);
    await server.register(gedcomRoutes);
    await server.register(storiesRoutes);
    await server.register(assetsRoutes);
    await server.register(geocodingRoutes);
    await server.register(mapRoutes);

    // Phase 3.9.3 Static Asset Delivery Performance
    await server.register(fastifyStatic, {
        root: path.resolve(config.dataDir, 'assets'),
        prefix: '/assets/',
        acceptRanges: true,
        etag: true,
        cacheControl: true,
        maxAge: 31536000000, // 365 days in ms
        immutable: true,
        // @fastify/static v10 passes a FastifyReply here (v9 passed the raw
        // ServerResponse), so use reply.header() rather than res.setHeader().
        setHeaders: (reply, filePath) => {
            // `private`: a shared cache (proxy, CDN) must not hand a family file to someone else,
            // such as a guest asking for a file hidden from guests (§6.14)
            reply.header('Cache-Control', 'private, max-age=31536000, immutable');
            // Any editor can upload files, and they are served from the app's origin:
            // opened directly, an SVG (or an HTML file dropped into the data folder)
            // would run script with the viewer's session. Sandbox them into an opaque
            // origin. PDFs are left alone: a sandbox breaks the browser's PDF viewer,
            // whose scripting never runs on the page's origin anyway.
            if (path.extname(filePath).toLowerCase() !== '.pdf') {
                reply.header('Content-Security-Policy', ASSET_CSP);
            }
        }
    });

    if (config.clientDist && indexHtml !== undefined) {
        const clientDist = path.resolve(config.clientDist);
        await server.register(fastifyStatic, {
            root: clientDist,
            prefix: '/',
            decorateReply: false,
            // Routes are registered per file at boot, so unknown paths reach the
            // not-found handler below (SPA fallback) instead of a static 404.
            wildcard: false,
            index: false,
            setHeaders: (reply, filePath) => {
                // Vite puts content-hashed build output under static/; everything else
                // (index.html, icons, basemap) may change between releases.
                const rel = path.relative(clientDist, filePath);
                reply.header('Cache-Control', rel.startsWith(`static${path.sep}`)
                    ? 'public, max-age=31536000, immutable'
                    : 'no-cache');
            },
        });

        server.setNotFoundHandler((request, reply) => {
            const pathname = request.url.split('?')[0];
            const isPage = (request.method === 'GET' || request.method === 'HEAD')
                && isAppShellPath(pathname)
                && !pathname.startsWith('/static/');
            if (!isPage) {
                return reply.status(404).send({ error: `Route ${request.method}:${pathname} not found`, code: 'NOT_FOUND' });
            }
            return reply.header('Cache-Control', 'no-cache').type('text/html; charset=utf-8').send(indexHtml);
        });
    }

    return server;
}

async function readIndexHtml(clientDist: string): Promise<string> {
    const indexPath = path.resolve(clientDist, 'index.html');
    try {
        return await fs.readFile(indexPath, 'utf-8');
    } catch (err) {
        throw new Error(`CLIENT_DIST=${clientDist} has no index.html: build the client first (cd client && npm run build).`, { cause: err });
    }
}

export async function closeServer(server: FastifyInstance): Promise<void> {
    await server.close();
}
