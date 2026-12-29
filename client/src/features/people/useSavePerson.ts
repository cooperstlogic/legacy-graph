import { useCallback } from 'react';
import { toast } from 'sonner';
import { toastFailure } from '@/shared/lib/errorToast';
import { useUpdatePerson } from '@/shared/api/hooks';
import { useSession } from '@/shared/api/auth';
import type { PersonDetail } from '@/shared/api/people';
import type { BaseVersion } from '@/shared/api/versions';
import { notifyConflict } from '@/shared/lib/conflictToast';

export interface SavePersonOptions {
    /** Toast on success (omit for none). */
    success?: string;
    /** Toast on failure other than a conflict. */
    failure: string;
    /** Named in the conflict toast, e.g. "Anna Bach". */
    subject?: string;
    /** Version the change was built from; defaults to the cached person's. */
    baseVersion?: BaseVersion;
    onSuccess?: (saved: PersonDetail) => void;
    onError?: (error: unknown) => void;
}

/**
 * `PUT /api/people/:id` for short-lived editors, with optimistic concurrency (§5.5): on 409
 * the caller's form stays as it is and a toast names who changed the person, with an
 * Overwrite action that re-sends the same change against the current version.
 */
export function useSavePerson() {
    const updatePerson = useUpdatePerson();
    const me = useSession().data?.username ?? null;
    const { mutate } = updatePerson;

    const savePerson = useCallback((id: string, updates: Record<string, unknown>, options: SavePersonOptions) => {
        const run = (baseVersion: BaseVersion) => mutate({ id, updates, baseVersion }, {
            onSuccess: (saved) => {
                if (options.success) toast.success(options.success);
                options.onSuccess?.(saved);
            },
            onError: (error) => {
                const handled = notifyConflict(error, {
                    subject: options.subject ?? 'This person',
                    me,
                    onOverwrite: (version) => run(version),
                });
                if (!handled) toastFailure(options.failure, error);
                options.onError?.(error);
            },
        });
        run(options.baseVersion);
    }, [mutate, me]);

    return { savePerson, isPending: updatePerson.isPending, me };
}
