// src/api/routes/users.ts — admin user management (SPECIFICATION.md §7.3 User management)
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppInstance } from '../types';
import { addUser, publicUser, removeUser, updateUser, UserError } from '../../core/authUsers';

const PASSWORD_RATE_LIMIT = { rateLimit: { max: 10, timeWindow: '1 minute' } };

export function sendUserError(reply: FastifyReply, err: unknown) {
    if (err instanceof UserError) return reply.status(err.status).send({ error: err.message, code: err.code });
    throw err;
}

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
            try {
                const user = await authStore.update(async config => {
                    const { config: next, user } = await updateUser(config, request.params.username, request.body ?? {});
                    return { config: next, result: user };
                });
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
