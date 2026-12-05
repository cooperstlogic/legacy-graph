import { describe, it, expect, vi } from 'vitest';
import { withUnauthorizedReporting } from './auth';

function fakeFetch(status: number) {
    return vi.fn(async () => new Response('{}', { status }));
}

describe('withUnauthorizedReporting', () => {
    it('reports a 401 from the API', async () => {
        const onUnauthorized = vi.fn();
        const wrapped = withUnauthorizedReporting(fakeFetch(401), onUnauthorized);
        const res = await wrapped('/api/people');
        expect(res.status).toBe(401);
        expect(onUnauthorized).toHaveBeenCalledOnce();
    });

    it('reports a 401 from data assets', async () => {
        const onUnauthorized = vi.fn();
        await withUnauthorizedReporting(fakeFetch(401), onUnauthorized)('/assets/photo.jpg');
        expect(onUnauthorized).toHaveBeenCalledOnce();
    });

    it('reports a 401 for a Request or URL on this origin', async () => {
        const onUnauthorized = vi.fn();
        const wrapped = withUnauthorizedReporting(fakeFetch(401), onUnauthorized);
        await wrapped(new URL('/api/stories', 'http://localhost/'), undefined, 'http://localhost');
        await wrapped(new Request('http://localhost/api/search?q=x'), undefined, 'http://localhost');
        expect(onUnauthorized).toHaveBeenCalledTimes(2);
    });

    it('ignores a failed login (wrong password)', async () => {
        const onUnauthorized = vi.fn();
        await withUnauthorizedReporting(fakeFetch(401), onUnauthorized)('/api/auth/login', { method: 'POST' });
        expect(onUnauthorized).not.toHaveBeenCalled();
    });

    it('ignores other statuses and other origins', async () => {
        const onUnauthorized = vi.fn();
        await withUnauthorizedReporting(fakeFetch(200), onUnauthorized)('/api/people');
        await withUnauthorizedReporting(fakeFetch(403), onUnauthorized)('/api/people');
        await withUnauthorizedReporting(fakeFetch(401), onUnauthorized)('https://tiles.example/api/x', undefined, 'http://localhost');
        expect(onUnauthorized).not.toHaveBeenCalled();
    });
});
