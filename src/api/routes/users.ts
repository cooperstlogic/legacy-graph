// src/api/routes/users.ts — admin user management (SPECIFICATION.md §7.3 User management)
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppInstance } from '../types';
import { addUser, publicUser, removeUser, updateUser } from '../../core/authUsers';
import { issueToken } from '../middleware/auth';
import { requestUsername } from '../versioning';
import { sendUserError, setSessionCookie } from '../session';

// Password resets are rate-limited like login; other edits (role, email) are not. Checked
// after the body is parsed (preHandler), so only requests that set a password count.
const PASSWORD_RATE_LIMIT = {
    rateLimit: {
        max: 10,
        timeWindow: '1 minute',
        hook: 'preHandler' as const,
        allowList: (request: FastifyRequest) => (request.body as { password?: unknown } | undefined)?.password === undefined,
    },
};

export async function usersRoutes(server: FastifyInstance) {
    const { authStore } = (server as AppInstance).appServices;

    const notConfigured = (reply: FastifyReply) => reply.status(409).send({
        error: 'Login is not set up on this server. Add the first user with npm run auth:add-user, then restart.',
        code: 'AUTH_NOT_CONFIGURED',
    });

    server.get('/api/users', { config: { role: 'admin' } }, async (_request, reply) => {
        if (!authStore) return notConfigured(reply);
        await authStore.refresh();
        return { users: authStore.config.users.map(publicUser) };
    });

    server.post<{ Body: { username?: unknown; password?: unknown; role?: unknown; email?: unknown } }>(
        '/api/users', { config: { role: 'admin' } }, async (request, reply) => {
            if (!authStore) return notConfigured(reply);
            try {
                const user = await authStore.update(async config => {
                    const { config: next, user } = await addUser(config, request.body ?? {});
                    return { config: next, result: user };
                });
                return reply.status(201).send(publicUser(user));
            } catch (err) {
                return sendUserError(reply, err);
            }
        });

    server.patch<{ Params: { username: string }; Body: { role?: unknown; password?: unknown; email?: unknown } }>(
        '/api/users/:username', { config: { role: 'admin', ...PASSWORD_RATE_LIMIT } }, async (request, reply) => {
            if (!authStore) return notConfigured(reply);
            const self = requestUsername(request) === request.params.username;
            try {
                const { user, token } = await authStore.update(async config => {
                    const { config: next, user } = await updateUser(config, request.params.username, request.body ?? {});
                    // An admin changing their own password or role stays signed in here
                    // (their other sessions end), as with POST /api/auth/password.
                    return { config: next, result: { user, token: self ? issueToken(next, user.username) : null } };
                });
                if (token) setSessionCookie(request, reply, token);
                return publicUser(user);
            } catch (err) {
                return sendUserError(reply, err);
            }
        });

    server.delete<{ Params: { username: string } }>(
        '/api/users/:username', { config: { role: 'admin' } }, async (request, reply) => {
            if (!authStore) return notConfigured(reply);
            try {
                await authStore.update(async config => ({ ...removeUser(config, request.params.username), result: null }));
                return reply.status(204).send();
            } catch (err) {
                return sendUserError(reply, err);
            }
        });
}
