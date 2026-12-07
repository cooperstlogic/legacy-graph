import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authenticateUser, issueToken, verifyToken } from '../middleware/auth';
import { userRole } from '../../schemas/AuthSchema';
import { changeOwnPassword } from '../../core/authUsers';
import { requestUsername } from '../versioning';
import { sendUserError } from './users';
import type { AppInstance } from '../types';

const isProduction = process.env.NODE_ENV === 'production';

/** Mark the cookie Secure when the client reached us over HTTPS. `request.protocol`
 *  honours X-Forwarded-Proto only from a proxy listed in TRUST_PROXY. */
function isSecure(request: FastifyRequest): boolean {
    return isProduction || request.protocol === 'https';
}

function setSessionCookie(request: FastifyRequest, reply: FastifyReply, token: string): void {
    reply.setCookie('token', token, {
        httpOnly: true,
        path: '/',
        sameSite: 'strict',
        secure: isSecure(request)
    });
}

export async function authRoutes(server: FastifyInstance) {
    const { authStore } = (server as AppInstance).appServices;

    server.post<{
        Body: { username?: string; password?: string }
    }>('/api/auth/login', {
        // Brute-force protection: every attempt counts, successful or not
        config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    }, async (request, reply) => {
        const { username, password } = request.body || {};

        if (!username || !password) {
            return reply.status(400).send({
                error: 'Username and password are required',
                code: 'MISSING_CREDENTIALS'
            });
        }

        if (!authStore) {
            return reply.status(500).send({
                error: 'Authentication is not configured',
                code: 'AUTH_NOT_CONFIGURED'
            });
        }

        await authStore.refresh();
        const authConfig = authStore.config;
        const authenticatedUser = await authenticateUser(authConfig, username, password);
        if (!authenticatedUser) {
            return reply.status(401).send({
                error: 'Invalid username or password',
                code: 'INVALID_CREDENTIALS'
            });
        }

        setSessionCookie(request, reply, issueToken(authConfig, authenticatedUser));
        return { message: 'Login successful', username: authenticatedUser };
    });

    // Anyone signed in may sign out (the default for POST would be editor).
    server.post('/api/auth/logout', { config: { role: 'viewer' } }, async (request, reply) => {
        reply.clearCookie('token', {
            path: '/',
            httpOnly: true,
            sameSite: 'strict',
            secure: isSecure(request)
        });

        return { message: 'Logout successful' };
    });

    // Public: lets the client decide whether to show the login page.
    server.get('/api/auth/session', async (request) => {
        // Auth off: no logins, and everyone can do everything.
        if (!authStore) return { authEnabled: false, username: null, role: 'admin' };
        await authStore.refresh();
        const token = request.cookies?.token;
        const decoded = token ? verifyToken(authStore.config, token) : null;
        const user = decoded ? authStore.findUser(decoded.username) : undefined;
        return { authEnabled: true, username: user?.username ?? null, role: user ? userRole(user) : null };
    });

    // Any signed-in user changes their own password. Ends their other sessions and renews
    // this one. A wrong current password is 400, since 401 would mean "signed out".
    server.post<{ Body: { currentPassword?: unknown; newPassword?: unknown } }>('/api/auth/password', {
        config: { role: 'viewer', rateLimit: { max: 10, timeWindow: '1 minute' } },
    }, async (request, reply) => {
        const username = requestUsername(request);
        if (!authStore || !username) {
            return reply.status(409).send({ error: 'Login is not set up on this server', code: 'AUTH_NOT_CONFIGURED' });
        }
        try {
            const { currentPassword, newPassword } = request.body ?? {};
            await authStore.update(async config => ({
                config: (await changeOwnPassword(config, username, currentPassword, newPassword)).config,
                result: null,
            }));
            setSessionCookie(request, reply, issueToken(authStore.config, username));
            return { message: 'Password changed' };
        } catch (err) {
            return sendUserError(reply, err);
        }
    });
}
