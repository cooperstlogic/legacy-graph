import { FastifyInstance } from 'fastify';
import { authenticateUser, issueToken, verifyToken } from '../middleware/auth';
import { userRole } from '../../schemas/AuthSchema';
import { changeOwnPassword } from '../../core/authUsers';
import { requestUsername } from '../versioning';
import { isSecure, sendUserError, setSessionCookie } from '../session';
import type { AppInstance } from '../types';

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

    // Public: only clears the cookie, even for an expired token or a removed user.
    server.post('/api/auth/logout', async (request, reply) => {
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
        if (!authStore) return { authEnabled: false, username: null, role: 'admin', guestAccess: false, sessionExpired: false };
        await authStore.refresh();
        const token = request.cookies?.token;
        const user = token ? verifyToken(authStore.config, token) : null;
        return {
            authEnabled: true,
            username: user?.username ?? null,
            role: user ? userRole(user) : null,
            guestAccess: authStore.config.guest_access === true,
            // A cookie that no longer works (expired, password changed, user removed). Every
            // guarded request with it gets 401, so the client must ask to sign in (or clear it
            // by signing out, to continue as a guest) rather than show the guest view (§6.14).
            sessionExpired: !!token && !user,
        };
    });

    // Admins turn guest access on or off (SPECIFICATION.md §6.14). Applies at once.
    server.put<{ Body: { enabled?: unknown } }>('/api/auth/guest-access', { config: { role: 'admin' } }, async (request, reply) => {
        if (!authStore) {
            return reply.status(409).send({ error: 'Login is not set up on this server', code: 'AUTH_NOT_CONFIGURED' });
        }
        const enabled = request.body?.enabled;
        if (typeof enabled !== 'boolean') {
            return reply.status(400).send({ error: 'enabled must be true or false', code: 'VALIDATION_ERROR' });
        }
        try {
            await authStore.update(async config => ({ config: { ...config, guest_access: enabled }, result: undefined }));
        } catch (err) {
            return sendUserError(reply, err);
        }
        return { guestAccess: enabled };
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
            // The token is issued from the config this change wrote, inside the write lock,
            // so a later change (an admin's reset) still revokes it.
            const token = await authStore.update(async config => {
                const next = (await changeOwnPassword(config, username, currentPassword, newPassword)).config;
                return { config: next, result: issueToken(next, username) };
            });
            setSessionCookie(request, reply, token);
            return { message: 'Password changed' };
        } catch (err) {
            return sendUserError(reply, err);
        }
    });
}
