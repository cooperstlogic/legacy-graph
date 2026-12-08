// src/api/middleware/auth.ts
import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import * as fs from 'fs/promises';
import * as path from 'path';
import { loadYaml } from '../../core/yaml';
import { currentWriteContext } from '../../core/writeContext';
import type { AuthStore } from '../../core/AuthStore';
import { AuthConfig, AuthConfigSchema, userRole, type Role } from '../../schemas/AuthSchema';

// Routes that do NOT require authentication (method + route pattern)
const PUBLIC_ROUTES: Array<{ method: string; url: string }> = [
    { method: 'POST', url: '/api/auth/login' },
    // Only clears the cookie, so it must work for an expired token or a removed user.
    { method: 'POST', url: '/api/auth/logout' },
    // Tells a signed-out client to show the login page.
    { method: 'GET', url: '/api/auth/session' },
    { method: 'GET', url: '/api/system/status' },
    { method: 'GET', url: '/api/system/hydration/stream' },
];

/**
 * What a request reaches, judged by the route the router matched, never by the raw
 * URL: the router decodes the path, so `/%61pi/people` is the `/api/people` route.
 * - `api`: an `/api/*` route; `assets`: data assets under `/assets/`;
 * - `app`: the client app shell (index.html, build files) or no route at all (404 /
 *   SPA fallback). Neither holds family data.
 */
export function routeKind(request: FastifyRequest): 'api' | 'assets' | 'app' {
    const pattern = request.routeOptions?.url;
    if (!pattern) return 'app';
    if (pattern === '/api' || pattern.startsWith('/api/')) return 'api';
    if (pattern.startsWith('/assets/')) return 'assets';
    return 'app';
}

export function isPublicRoute(request: FastifyRequest): boolean {
    // The client app shell must load to show the login page.
    if (routeKind(request) === 'app') return true;
    const pattern = request.routeOptions?.url;
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    return PUBLIC_ROUTES.some(route => route.method === method && route.url === pattern);
}

/**
 * Load and validate auth config from /_meta/auth.yaml.
 * Returns null if the file doesn't exist (auth disabled).
 */
export async function loadAuthConfig(dataDir: string): Promise<AuthConfig | null> {
    const authPath = path.join(dataDir, '_meta', 'auth.yaml');
    try {
        const raw = await fs.readFile(authPath, 'utf-8');
        const parsed = loadYaml(raw);
        return AuthConfigSchema.parse(parsed);
    } catch (err: unknown) {
        if (err instanceof Error && 'code' in err && (err as NodeJS.ErrnoException).code === 'ENOENT') {
            return null; // No auth file — auth disabled
        }
        throw new Error(`Invalid auth config at ${authPath}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
}

/**
 * Authenticate a user against the auth config.
 * Returns the username if valid, null otherwise.
 */
export async function authenticateUser(
    authConfig: AuthConfig,
    username: string,
    password: string
): Promise<string | null> {
    const user = authConfig.users.find(u => u.username === username);
    if (!user) return null;

    const valid = await bcrypt.compare(password, user.password_hash);
    return valid ? user.username : null;
}

/**
 * Issue a JWT token for the given username.
 */
export function issueToken(authConfig: AuthConfig, username: string): string {
    const user = authConfig.users.find(u => u.username === username);
    return jwt.sign(
        { username, tv: user?.token_version ?? 0 },
        authConfig.jwt_secret,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- jwt.sign expiresIn accepts string but types require number|undefined
        { expiresIn: authConfig.session_expiry as any }
    );
}

/**
 * Verify a JWT token. Returns the decoded payload or null if invalid/expired.
 */
export function verifyToken(
    authConfig: AuthConfig,
    token: string
): { username: string } | null {
    try {
        const decoded = jwt.verify(token, authConfig.jwt_secret) as { username: string; tv?: number };
        // Revoked: the user is gone, or their password or role changed since it was issued.
        const user = authConfig.users.find(u => u.username === decoded.username);
        if (!user || (decoded.tv ?? 0) !== (user.token_version ?? 0)) return null;
        return { username: decoded.username };
    } catch {
        return null;
    }
}

/**
 * Register the auth guard as a Fastify onRequest hook.
 * If authConfig is null, auth is disabled and all routes are public.
 */
export function registerAuthGuard(
    server: FastifyInstance,
    authStore: AuthStore | null
): void {
    if (!authStore) return; // Auth disabled — no guard

    server.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply) => {
        if (isPublicRoute(request)) {
            return; // Skip auth for public routes
        }

        await authStore.refresh();
        const authConfig = authStore.config;

        const token = request.cookies?.token;

        if (!token) {
            return reply.status(401).send({
                error: 'Authentication required',
                code: 'UNAUTHORIZED'
            });
        }

        const decoded = verifyToken(authConfig, token);
        if (!decoded) {
            return reply.status(401).send({
                error: 'Invalid or expired token',
                code: 'INVALID_TOKEN'
            });
        }

        // The role comes from auth.yaml, not the token, and a removed user is signed out.
        const user = authConfig.users.find(u => u.username === decoded.username);
        if (!user) {
            return reply.status(401).send({
                error: 'Invalid or expired token',
                code: 'INVALID_TOKEN'
            });
        }

        // Attach user info to request for downstream use
        const sessionUser: { username: string; role: Role } = { username: user.username, role: userRole(user) };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Fastify request decoration for auth user
        (request as any).user = sessionUser;
        // Commits for this request's writes are authored by this user.
        const writeContext = currentWriteContext();
        if (writeContext) writeContext.username = user.username;
    });
}
