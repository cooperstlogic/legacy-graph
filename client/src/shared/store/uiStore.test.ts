import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** A Storage-like Map, so the store can persist in a test. */
function fakeStorage(initial: Record<string, string> = {}) {
    const map = new Map(Object.entries(initial));
    return {
        getItem: (k: string) => map.get(k) ?? null,
        setItem: (k: string, v: string) => { map.set(k, v); },
        removeItem: (k: string) => { map.delete(k); },
        map,
    };
}

async function loadStore() {
    vi.resetModules();
    return (await import('./uiStore')).useUIStore;
}

describe('uiStore navCollapsed (SPECIFICATION.md §6.2.2 desktop rail)', () => {
    beforeEach(() => vi.stubGlobal('document', undefined));
    afterEach(() => vi.unstubAllGlobals());

    it('starts expanded, and keeps a collapse in localStorage', async () => {
        const storage = fakeStorage();
        vi.stubGlobal('localStorage', storage);
        const store = await loadStore();
        expect(store.getState().navCollapsed).toBe(false);

        store.getState().toggleNavCollapsed();
        expect(store.getState().navCollapsed).toBe(true);
        expect(storage.map.get('nav-collapsed-v1')).toBe('true');

        store.getState().toggleNavCollapsed();
        expect(store.getState().navCollapsed).toBe(false);
        expect(storage.map.get('nav-collapsed-v1')).toBe('false');
    });

    it('starts collapsed when it was collapsed before', async () => {
        vi.stubGlobal('localStorage', fakeStorage({ 'nav-collapsed-v1': 'true' }));
        expect((await loadStore()).getState().navCollapsed).toBe(true);
    });

    it('starts expanded when localStorage is missing or unreadable', async () => {
        vi.stubGlobal('localStorage', undefined);
        expect((await loadStore()).getState().navCollapsed).toBe(false);
        vi.stubGlobal('localStorage', { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } });
        const store = await loadStore();
        expect(store.getState().navCollapsed).toBe(false);
        expect(() => store.getState().toggleNavCollapsed()).not.toThrow();
        expect(store.getState().navCollapsed).toBe(true);
    });
});

describe('uiStore personPanels (SPECIFICATION.md §6.5.1 Desktop)', () => {
    beforeEach(() => vi.stubGlobal('document', undefined));
    afterEach(() => vi.unstubAllGlobals());

    it('keeps the person page columns for the session only', async () => {
        const storage = fakeStorage();
        vi.stubGlobal('localStorage', storage);
        const store = await loadStore();
        expect(store.getState().personPanels.collapsed).toEqual({ identity: false, timeline: false, context: false });

        const next = {
            sizes: { identity: 30, timeline: 40, context: 30 },
            collapsed: { identity: true, timeline: false, context: false },
        };
        store.getState().setPersonPanels(next);
        expect(store.getState().personPanels).toEqual(next);
        expect(storage.map.size).toBe(0);
    });
});
