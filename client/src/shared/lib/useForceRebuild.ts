import { create } from 'zustand';
import { toast } from 'sonner';
import { throwApiError } from '@/shared/api/errors';
import { toastFailure } from '@/shared/lib/errorToast';

export const REBUILD_CONFIRM_TITLE = 'Rebuild the graph from the data files?';
export const REBUILD_CONFIRM_DESCRIPTION =
    'Every person and story is read again and the search index is rebuilt. The app is unavailable until it finishes.';

/**
 * Whether a Force Rebuild is running. App-wide rather than per component, so Settings and the
 * Command Palette see the same rebuild, and it outlives a page the hydration overlay unmounts.
 */
export const useRebuildStore = create<{ rebuilding: boolean }>(() => ({ rebuilding: false }));

/**
 * Force Rebuild (POST /api/system/rebuild, admins; SPECIFICATION.md §6.4, §6.12). The server
 * replies once the graph has been rehydrated, so `rebuilding` lasts until the request settles.
 * A call while one is running is ignored.
 */
export async function runForceRebuild(): Promise<void> {
    if (useRebuildStore.getState().rebuilding) return;
    useRebuildStore.setState({ rebuilding: true });
    try {
        const res = await fetch('/api/system/rebuild', { method: 'POST' });
        if (!res.ok) await throwApiError(res);
        toast.success('Graph rebuilt');
    } catch (error) {
        toastFailure('Could not rebuild the graph', error);
    } finally {
        useRebuildStore.setState({ rebuilding: false });
    }
}

export function useRebuilding(): boolean {
    return useRebuildStore((s) => s.rebuilding);
}
