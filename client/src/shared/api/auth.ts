import { clearTrail } from '@/shared/lib/navTrail';
import { clearKeptState } from '@/shared/lib/keptState';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { throwApiError } from './errors';
import { toastFailure } from '@/shared/lib/errorToast';
import { resetNotebookSaves } from '@/shared/store/notebookSaves';

export type Role = 'viewer' | 'editor' | 'admin';

export interface Session {
    /** False when the server has no _meta/auth.yaml: everyone is let in. */
    authEnabled: boolean;
    username: string | null;
    /** Null when signed out; 'admin' when auth is off. */
    role: Role | null;
    /** Signed-out visitors may browse read-only as guests (SPECIFICATION.md §6.14). */
    guestAccess?: boolean;
    /** The session cookie is there but no longer valid (expired, password changed, user
     *  removed): every request with it is refused, so the user must sign in or sign out. */
    sessionExpired?: boolean;
}

/** A signed-out visitor browsing as a guest: read-only, private people hidden by the server. */
export function isGuestSession(session: Session | undefined): boolean {
    return !!session?.authEnabled && !session.username && session.guestAccess === true && session.sessionExpired !== true;
}

/**
 * What AuthGate shows: the app; the login page; or the login page offering "Continue as
 * guest" (guest access on, and either the guest asked to sign in or their old session ended).
 * An unknown session (the check failed) shows the app, whose own error states explain it.
 */
export function authGateView(session: Session | undefined, loginRequested: boolean): 'app' | 'login' | 'login-or-guest' {
    if (!session?.authEnabled || session.username) return 'app';
    const guestAccess = session.guestAccess === true;
    if (!guestAccess) return 'login';
    return loginRequested || session.sessionExpired === true ? 'login-or-guest' : 'app';
}

export function useIsGuest(): boolean {
    return isGuestSession(useSession().data);
}

export interface Permissions {
    /** Create, edit, upload, import (additive), delete stories. */
    canEdit: boolean;
    /** Replace import, rebuild, delete people, delete asset files. */
    isAdmin: boolean;
    /** Download the tree as GEDCOM: every signed-in role, never a guest (§5.3). */
    canExport: boolean;
}

/** What the UI offers. The server enforces roles regardless, so an unknown session
 *  (the check failed) shows everything and any refusal comes back as a 403 toast. */
export function permissionsFor(session: Session | undefined): Permissions {
    if (isGuestSession(session)) return { canEdit: false, isAdmin: false, canExport: false };
    const role = session?.role ?? 'admin';
    return { canEdit: role !== 'viewer', isAdmin: role === 'admin', canExport: true };
}

export function usePermissions(): Permissions {
    return permissionsFor(useSession().data);
}

export const SESSION_QUERY_KEY = ['auth', 'session'] as const;

async function getSession(): Promise<Session> {
    const res = await fetch('/api/auth/session');
    if (!res.ok) throw new Error(`Could not check the session (${res.status})`);
    return res.json();
}

export function useSession() {
    return useQuery({
        queryKey: SESSION_QUERY_KEY,
        queryFn: getSession,
        staleTime: Infinity,
        retry: 2,
    });
}

export class LoginError extends Error {}

export function useLogin() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ username, password }: { username: string; password: string }) => {
            const res = await fetch('/api/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => ({}));
                throw new LoginError(body.error || `Sign-in failed (${res.status})`);
            }
        },
        onSuccess: async () => {
            // Drop anything fetched while signed out (401s) before showing the app.
            queryClient.removeQueries({ predicate: q => q.queryKey[0] !== SESSION_QUERY_KEY[0] });
            await queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
        },
    });
}

/** `failure`: what to say when the server can't be told. The cookie is still there then, so the
 *  user is still signed in, and the page must not look otherwise. */
export function useLogout(failure = 'Failed to sign out. You are still signed in.') {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async () => {
            const res = await fetch('/api/auth/logout', { method: 'POST' });
            if (!res.ok) await throwApiError(res);
        },
        onError: (error) => toastFailure(failure, error),
        onSuccess: () => {
            // Show the login page first (which unmounts the app), then drop the family
            // data so it doesn't linger in the cache for the next person at this browser.
            // Not queryClient.clear(): that would detach the gate from the session query.
            queryClient.setQueryData<Session>(SESSION_QUERY_KEY, { authEnabled: true, username: null, role: null });
            queryClient.removeQueries({ predicate: q => q.queryKey[0] !== SESSION_QUERY_KEY[0] });
            resetNotebookSaves();
            clearTrail();
            clearKeptState();
            // With guest access on, the app comes back as a guest's (on a fresh cache)
            void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
        },
    });
}

function requestPath(input: RequestInfo | URL, origin: string): string | null {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, origin);
    return url.origin === new URL(origin).origin ? url.pathname : null;
}

/**
 * Wrap fetch so that any 401 from this server's API or data assets (an expired or
 * cleared session) calls `onUnauthorized`. A failed login is not reported: the login
 * page shows that error itself. A 403 from this server's API (the role doesn't allow
 * it) calls `onForbidden`.
 */
export function withUnauthorizedReporting(
    baseFetch: typeof fetch,
    onUnauthorized: () => void,
    onForbidden: () => void = () => {},
): (input: RequestInfo | URL, init?: RequestInit, origin?: string) => Promise<Response> {
    return async (input, init, origin = globalThis.location?.origin ?? 'http://localhost') => {
        const res = await baseFetch(input, init);
        if (res.status === 401) {
            const pathname = requestPath(input, origin);
            if (pathname && (pathname.startsWith('/api/') || pathname.startsWith('/assets/'))
                && pathname !== '/api/auth/login') {
                onUnauthorized();
            }
        } else if (res.status === 403) {
            const pathname = requestPath(input, origin);
            if (pathname?.startsWith('/api/')) onForbidden();
        }
        return res;
    };
}

/** Install the 401 / 403 reporting on window.fetch for the whole app. */
export function installUnauthorizedReporting(onUnauthorized: () => void, onForbidden?: () => void) {
    const wrapped = withUnauthorizedReporting(window.fetch.bind(window), onUnauthorized, onForbidden);
    window.fetch = (input, init) => wrapped(input, init);
}

// ── Accounts (SPECIFICATION.md §7.3 User management) ────────────────────────────────

export interface ManagedUser {
    username: string;
    role: Role;
    email: string | null;
}

export const USERS_QUERY_KEY = ['auth', 'users'] as const;

async function sendJson<T>(url: string, method: string, body?: unknown): Promise<T> {
    const res = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) await throwApiError(res);
    return (res.status === 204 ? undefined : await res.json()) as T;
}

export function useUsers(enabled: boolean) {
    return useQuery({
        queryKey: USERS_QUERY_KEY,
        queryFn: async () => (await sendJson<{ users: ManagedUser[] }>('/api/users', 'GET')).users,
        enabled,
    });
}

function useUsersMutation<V>(fn: (vars: V) => Promise<unknown>) {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: fn,
        onSettled: () => queryClient.invalidateQueries({ queryKey: USERS_QUERY_KEY }),
    });
}

export const useAddUser = () => useUsersMutation((v: { username: string; password: string; role: Role; email?: string }) =>
    sendJson('/api/users', 'POST', v));

export const useUpdateUser = () => useUsersMutation(({ username, ...changes }: { username: string; role?: Role; password?: string; email?: string | null }) =>
    sendJson(`/api/users/${encodeURIComponent(username)}`, 'PATCH', changes));

export const useRemoveUser = () => useUsersMutation((username: string) =>
    sendJson(`/api/users/${encodeURIComponent(username)}`, 'DELETE'));

export function useChangePassword() {
    return useMutation({
        mutationFn: (v: { currentPassword: string; newPassword: string }) => sendJson('/api/auth/password', 'POST', v),
    });
}

/** Admins turn guest access on or off (SPECIFICATION.md §6.14). */
export function useSetGuestAccess() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: (enabled: boolean) => sendJson<{ guestAccess: boolean }>('/api/auth/guest-access', 'PUT', { enabled }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY }),
    });
}
