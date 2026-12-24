import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    advanceBase, cacheConflictCurrent, conflictOf, describeConflict, followWrites, noteWriteFromResponse, onWrite, overwriteVersion,
    parseVersionHeader, serializeWrites, versionedFetch, type WriteEvent,
} from './versions';
import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './client';

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

describe('parseVersionHeader', () => {
    it('strips quotes and W/', () => {
        expect(parseVersionHeader('"abc"')).toBe('abc');
        expect(parseVersionHeader('W/"abc"')).toBe('abc');
        expect(parseVersionHeader(null)).toBeNull();
    });
});

describe('followWrites', () => {
    const write = (id: string, previous: string, version: string) =>
        noteWriteFromResponse('person', id, new Response(null, { headers: { ETag: `"${version}"`, 'X-Previous-Version': `"${previous}"` } }));

    it("follows this tab's writes to its own entity until stopped", () => {
        const base = followWrites('person', 'a', 'v1');
        write('b', 'v1', 'x');
        expect(base.get()).toBe('v1');
        write('a', 'v1', 'v2');
        expect(base.get()).toBe('v2');
        base.stop();
        write('a', 'v2', 'v3');
        expect(base.get()).toBe('v2');
    });
});

describe('advanceBase', () => {
    const ev = (previous: string | null, version: string): WriteEvent =>
        ({ kind: 'story', id: 's', previous, version });
    it('moves to the new version only when the write replaced the base', () => {
        expect(advanceBase('v1', ev('v1', 'v2'))).toBe('v2');
        expect(advanceBase('v1', ev('v9', 'v10'))).toBe('v1');
        expect(advanceBase(null, ev(null, 'v1'))).toBe('v1');
    });
    it('moves on from * (an Overwrite of an unknown version) to the version it wrote', () => {
        expect(advanceBase('*', ev('v9', 'v10'))).toBe('v10');
    });
});

describe('serializeWrites', () => {
    it('runs writes for one key one after another, even when one fails', async () => {
        const order: string[] = [];
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const a = serializeWrites('k', async () => { order.push('a start'); await gate; order.push('a end'); throw new Error('x'); });
        const b = serializeWrites('k', async () => { order.push('b'); });
        const other = serializeWrites('other', async () => { order.push('other'); });
        await other;
        expect(order).toEqual(['a start', 'other']);
        release();
        await expect(a).rejects.toThrow('x');
        await b;
        expect(order).toEqual(['a start', 'other', 'a end', 'b']);
    });
});

describe('versionedFetch', () => {
    const unsubs: Array<() => void> = [];
    afterEach(() => { unsubs.splice(0).forEach(u => u()); });

    it('sends If-Match resolved when the request actually starts, and reports the write', async () => {
        const events: WriteEvent[] = [];
        unsubs.push(onWrite(e => events.push(e)));
        let base = 'v1';
        const seen: Array<string | null> = [];
        const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            seen.push(new Headers(init?.headers).get('If-Match'));
            const prev = base;
            base = prev === 'v1' ? 'v2' : 'v3';
            return jsonResponse(200, {}, { ETag: `"${base}"`, 'X-Previous-Version': `"${prev}"` });
        });
        unsubs.push(onWrite(e => { if (e.id === 'p1') base = e.version; }));

        await Promise.all([
            versionedFetch('person', 'p1', '/api/people/p1', { method: 'PUT' }, { ifMatch: () => base, fetchImpl }),
            versionedFetch('person', 'p1', '/api/people/p1', { method: 'PUT' }, { ifMatch: () => base, fetchImpl }),
        ]);
        expect(seen).toEqual(['"v1"', '"v2"']);
        expect(events.map(e => [e.previous, e.version])).toEqual([['v1', 'v2'], ['v2', 'v3']]);
    });

    it('sends no If-Match without a base version', async () => {
        const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            expect(new Headers(init?.headers).has('If-Match')).toBe(false);
            return jsonResponse(201, {}, { ETag: '"v1"' });
        });
        const events: WriteEvent[] = [];
        unsubs.push(onWrite(e => events.push(e)));
        await versionedFetch('story', 's1', '/api/stories', { method: 'POST' }, { fetchImpl });
        expect(events).toEqual([{ kind: 'story', id: 's1', previous: null, version: 'v1' }]);
    });

    it('throws an ApiError carrying the 409 body', async () => {
        const body = { error: 'changed', code: 'CONFLICT', current: { _version: 'v2' }, modified_by: 'bob', modified_at: null };
        const fetchImpl = vi.fn(async () => jsonResponse(409, body));
        const err = await versionedFetch('story', 's1', '/api/stories/s1', { method: 'PUT' }, { ifMatch: 'v1', fetchImpl })
            .catch(e => e);
        expect(err).toBeInstanceOf(ApiError);
        expect(err.status).toBe(409);
        expect(conflictOf(err)).toEqual(body);
        expect(conflictOf(new Error('x'))).toBeNull();
    });
});

describe('describeConflict', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    it('names the other user and when', () => {
        expect(describeConflict({ modified_by: 'bob', modified_at: '2026-12-06T11:57:00Z' }, { now }))
            .toBe('bob changed it 3 minutes ago');
    });
    it('recognises the current user', () => {
        expect(describeConflict({ modified_by: 'alice', modified_at: '2026-12-06T11:59:58Z' }, { me: 'alice', now }))
            .toBe('You changed it in another tab or window just now');
    });
    it('falls back when the writer is unknown', () => {
        expect(describeConflict({ modified_by: null, modified_at: null }, { now }))
            .toBe('Someone else (or a change outside the app) changed it');
        expect(describeConflict({ modified_by: null, modified_at: '2026-12-06T09:00:00Z' }, { now }))
            .toBe('Someone else (or a change outside the app) changed it 3 hours ago');
    });
});

describe('overwriteVersion', () => {
    it('uses current_version, then current._version', () => {
        expect(overwriteVersion({ current_version: 'v3', current: { _version: 'v2' }, modified_by: null, modified_at: null })).toBe('v3');
        expect(overwriteVersion({ current: { _version: 'v2' }, modified_by: null, modified_at: null })).toBe('v2');
    });
    it('falls back to * when the version is unknown, so Overwrite cannot conflict forever', () => {
        expect(overwriteVersion({ current_version: null, modified_by: null, modified_at: null })).toBe('*');
        expect(overwriteVersion({ modified_by: null, modified_at: null })).toBe('*');
    });
});

describe('cacheConflictCurrent', () => {
    const conflict = (current: unknown) => new ApiError(409, 'changed',
        { code: 'CONFLICT', current, current_version: 'v2', modified_by: 'bob', modified_at: null });

    it('puts the 409 current entity in the cache', () => {
        const qc = new QueryClient();
        qc.setQueryData(['story', 's1'], { id: 's1', content: 'old', _version: 'v1' });
        expect(cacheConflictCurrent(qc, ['story', 's1'], conflict({ id: 's1', content: 'theirs', _version: 'v2' }))).toBe(true);
        expect(qc.getQueryData(['story', 's1'])).toEqual({ id: 's1', content: 'theirs', _version: 'v2' });
    });

    it('leaves the cache alone for other errors or a 409 without current', () => {
        const qc = new QueryClient();
        qc.setQueryData(['story', 's1'], { id: 's1', _version: 'v1' });
        expect(cacheConflictCurrent(qc, ['story', 's1'], new Error('x'))).toBe(false);
        expect(cacheConflictCurrent(qc, ['story', 's1'], conflict(undefined))).toBe(false);
        expect(qc.getQueryData(['story', 's1'])).toEqual({ id: 's1', _version: 'v1' });
    });
});
