// src/api/middleware/roles.ts — role enforcement (SPECIFICATION.md §7.3 Roles)
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { roleAtLeast, type Role } from '../../schemas/AuthSchema';
import type { AuthStore } from '../../core/AuthStore';
import { isPublicRoute, routeKind } from './auth';
import { isGuest } from '../../core/privacy';

/** A route's required role: fixed, or decided from the request (e.g. a query flag). */
export type RouteRole = Role | ((request: FastifyRequest) => Role);

declare module 'fastify' {
    interface FastifyContextConfig {
        /** Role needed for this route. Default: viewer for GET/HEAD, editor otherwise. */
        role?: RouteRole;
        /** Reachable by a guest (guest access on, no session): read-only routes that filter
         *  private people (SPECIFICATION.md §6.14). */
        guest?: boolean;
    }
}

/** The signed-in user's role, or null when auth is off (then every request is allowed). */
export function requestRole(request: FastifyRequest): Role | null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- set by the auth guard (registerAuthGuard)
    const user = (request as any).user as { role?: Role } | undefined;
    return user?.role ?? null;
}

const FORBIDDEN = { error: "You don't have permission to do that", code: 'FORBIDDEN' };

function requiredRole(request: FastifyRequest): Role {
    const configured = request.routeOptions?.config?.role;
    if (typeof configured === 'function') return configured(request);
    if (configured) return configured;
    return request.method === 'GET' || request.method === 'HEAD' ? 'viewer' : 'editor';
}

/** Whether the request may act with `required` (always true when auth is off). */
export function hasRole(request: FastifyRequest, required: Role): boolean {
    const role = requestRole(request);
    return role === null || roleAtLeast(role, required);
}

/**
 * Check a role inside a handler, for the rare route whose requirement depends on its body
 * (GEDCOM import: `mode` is in a multipart body). Sends 403 and returns false when denied.
 */
export function assertRole(request: FastifyRequest, reply: FastifyReply, required: Role): boolean {
    if (hasRole(request, required)) return true;
    reply.status(403).send(FORBIDDEN);
    return false;
}

/**
 * Enforce roles on every route, keyed on the matched route. Must be registered after the
 * auth guard, which attaches the user and role. No-op when auth is off.
 */
export function registerRoleGuard(server: FastifyInstance, authStore: AuthStore | null): void {
    if (!authStore) return;
    server.addHook('onRequest', async (request, reply) => {
        if (routeKind(request) === 'app' || isPublicRoute(request)) return;
        // The auth guard lets a guest through only to a guest route
        if (isGuest(request)) return;
        const role = requestRole(request);
        if (role === null || !roleAtLeast(role, requiredRole(request))) {
            return reply.status(403).send(FORBIDDEN);
        }
    });
}
