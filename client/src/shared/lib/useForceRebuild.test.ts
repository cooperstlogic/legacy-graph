import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toast } from 'sonner';
import { runForceRebuild, useRebuildStore } from './useForceRebuild';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

/** A fetch whose response the test releases. */
function pendingFetch() {
    let release!: (res: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => { release = resolve; }));
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, release: (res: Response) => release(res) };
}

describe('runForceRebuild (SPECIFICATION.md §6.12)', () => {
    beforeEach(() => {
        vi.mocked(toast.success).mockClear();
        vi.mocked(toast.error).mockClear();
        useRebuildStore.setState({ rebuilding: false });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('stays rebuilding until the request settles, then says the graph was rebuilt', async () => {
        const { fetchMock, release } = pendingFetch();
        const done = runForceRebuild();
        expect(fetchMock).toHaveBeenCalledWith('/api/system/rebuild', { method: 'POST' });
        expect(useRebuildStore.getState().rebuilding).toBe(true);

        await new Promise((r) => setTimeout(r, 20));
        expect(useRebuildStore.getState().rebuilding).toBe(true);   // no timer re-enables it

        release(new Response('{}', { status: 200 }));
        await done;
        expect(useRebuildStore.getState().rebuilding).toBe(false);
        expect(toast.success).toHaveBeenCalledWith('Graph rebuilt');
    });

    it('ignores a second rebuild while one is running', async () => {
        const { fetchMock, release } = pendingFetch();
        const first = runForceRebuild();
        await runForceRebuild();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        release(new Response('{}', { status: 200 }));
        await first;
    });

    it('reports a failure and clears rebuilding', async () => {
        vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('network'))));
        await runForceRebuild();
        expect(useRebuildStore.getState().rebuilding).toBe(false);
        expect(toast.error).toHaveBeenCalledWith('Could not rebuild the graph');
        expect(toast.success).not.toHaveBeenCalled();
    });
});
