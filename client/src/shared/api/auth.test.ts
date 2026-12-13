import { describe, it, expect, vi } from 'vitest';
import { withUnauthorizedReporting, permissionsFor, isGuestSession, authGateView } from './auth';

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

describe('403 reporting', () => {
    it('reports a 403 FORBIDDEN from the API', async () => {
        const onForbidden = vi.fn();
        const wrapped = withUnauthorizedReporting(fakeFetch(403), vi.fn(), onForbidden);
        const res = await wrapped('/api/people', { method: 'POST' });
        expect(res.status).toBe(403);
        expect(onForbidden).toHaveBeenCalledOnce();
    });

    it('ignores a 403 from another origin', async () => {
        const onForbidden = vi.fn();
        await withUnauthorizedReporting(fakeFetch(403), vi.fn(), onForbidden)('https://example.com/api/x', undefined, 'http://localhost');
        expect(onForbidden).not.toHaveBeenCalled();
    });
});

describe('permissionsFor', () => {
    it('allows everything when auth is off', () => {
        expect(permissionsFor({ authEnabled: false, username: null, role: 'admin' })).toEqual({ canEdit: true, isAdmin: true, canExport: true });
    });

    it('follows the role when signed in', () => {
        expect(permissionsFor({ authEnabled: true, username: 'a', role: 'admin' })).toEqual({ canEdit: true, isAdmin: true, canExport: true });
        expect(permissionsFor({ authEnabled: true, username: 'e', role: 'editor' })).toEqual({ canEdit: true, isAdmin: false, canExport: true });
        expect(permissionsFor({ authEnabled: true, username: 'v', role: 'viewer' })).toEqual({ canEdit: false, isAdmin: false, canExport: true });
    });

    it('allows everything while the session is unknown (the server still enforces roles)', () => {
        expect(permissionsFor(undefined)).toEqual({ canEdit: true, isAdmin: true, canExport: true });
    });
});

describe('guest sessions', () => {
    const guest = { authEnabled: true, username: null, role: null, guestAccess: true } as const;

    it('is a guest when signed out with guest access on', () => {
        expect(isGuestSession(guest)).toBe(true);
        expect(isGuestSession({ ...guest, guestAccess: false })).toBe(false);
        expect(isGuestSession({ authEnabled: true, username: 'a', role: 'viewer', guestAccess: true })).toBe(false);
        expect(isGuestSession({ authEnabled: false, username: null, role: 'admin', guestAccess: false })).toBe(false);
        expect(isGuestSession(undefined)).toBe(false);
    });

    it('gives a guest read-only permissions', () => {
        expect(permissionsFor(guest)).toEqual({ canEdit: false, isAdmin: false, canExport: false });
    });
});

describe('authGateView', () => {
    const guest = { authEnabled: true, username: null, role: null, guestAccess: true, sessionExpired: false } as const;

    it('shows the app when auth is off, when signed in, or to a guest', () => {
        expect(authGateView({ authEnabled: false, username: null, role: 'admin', guestAccess: false }, false)).toBe('app');
        expect(authGateView({ authEnabled: true, username: 'a', role: 'viewer', guestAccess: true }, false)).toBe('app');
        expect(authGateView(guest, false)).toBe('app');
        expect(authGateView(undefined, false)).toBe('app');
    });

    it('asks to sign in without guest access, or when a guest asked to', () => {
        expect(authGateView({ ...guest, guestAccess: false }, false)).toBe('login');
        expect(authGateView(guest, true)).toBe('login-or-guest');
    });

    it('asks a user whose session ended to sign in, offering guest access only if it is on', () => {
        expect(authGateView({ ...guest, sessionExpired: true }, false)).toBe('login-or-guest');
        expect(authGateView({ ...guest, guestAccess: false, sessionExpired: true }, false)).toBe('login');
    });

    it('does not treat an ended session as a guest', () => {
        expect(isGuestSession({ ...guest, sessionExpired: true })).toBe(false);
    });
});
