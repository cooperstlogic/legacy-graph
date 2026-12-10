// src/api/session.ts — session cookie and account-error replies shared by the auth and users routes
import type { FastifyReply, FastifyRequest } from 'fastify';
import { UserError } from '../core/authUsers';
import { AuthFileInvalidError } from '../core/AuthStore';

const isProduction = process.env.NODE_ENV === 'production';

/** Mark the cookie Secure when the client reached us over HTTPS. `request.protocol`
 *  honours X-Forwarded-Proto only from a proxy listed in TRUST_PROXY. */
export function isSecure(request: FastifyRequest): boolean {
    return isProduction || request.protocol === 'https';
}

export function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string): void {
    reply.setCookie('token', token, {
        httpOnly: true,
        path: '/',
        sameSite: 'strict',
        secure: isSecure(request)
    });
}

/** Reply for a refused account change; anything else is rethrown. */
export function sendUserError(reply: FastifyReply, err: unknown) {
    if (err instanceof UserError) return reply.status(err.status).send({ error: err.message, code: err.code });
    if (err instanceof AuthFileInvalidError) return reply.status(409).send({ error: err.message, code: 'AUTH_FILE_INVALID' });
    throw err;
}
