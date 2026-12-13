import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { throwApiError } from '@/shared/api/errors';
import { toastFailure } from '@/shared/lib/errorToast';

export const REBUILD_CONFIRM_TITLE = 'Rebuild the graph from the data files?';

/**
 * Force Rebuild (POST /api/system/rebuild, admins), asked for first with a confirmation
 * toast: Settings → Cache Management and the Command Palette (SPECIFICATION.md §6.4, §6.12).
 */
export function useForceRebuild() {
    const [rebuilding, setRebuilding] = useState(false);

    const rebuild = useCallback(async () => {
        setRebuilding(true);
        try {
            const res = await fetch('/api/system/rebuild', { method: 'POST' });
            if (!res.ok) await throwApiError(res);
            toast.success('Rebuild started');
        } catch (error) {
            toastFailure('Could not start the rebuild', error);
        }
        // The hydration overlay takes over while the server reloads; keep the button
        // disabled for a moment so a second click doesn't queue another rebuild.
        setTimeout(() => setRebuilding(false), 3000);
    }, []);

    const confirmRebuild = useCallback(() => {
        toast(REBUILD_CONFIRM_TITLE, {
            description: 'Every person and story is read again and the search index is rebuilt. The app is unavailable until it finishes.',
            action: { label: 'Rebuild', onClick: () => { void rebuild(); } },
        });
    }, [rebuild]);

    return { rebuilding, confirmRebuild };
}
