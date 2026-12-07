import { toast } from 'sonner';
import { conflictOf, describeConflict } from '@/shared/api/versions';

/**
 * If `error` is a 409 CONFLICT (§5.5), show "<who> changed <subject> <when>. Your change was
 * not saved." with an Overwrite action, and return true. Otherwise return false so the
 * caller shows its usual error.
 */
export function notifyConflict(
    error: unknown,
    options: {
        subject: string;
        me?: string | null;
        /** Re-send the same change with If-Match set to the current version. Without it,
         *  the toast asks the user to try again. */
        onOverwrite?: (currentVersion: string | undefined) => void;
    },
): boolean {
    const conflict = conflictOf<{ _version?: string }>(error);
    if (!conflict) return false;
    const who = describeConflict(conflict, { me: options.me });
    const { onOverwrite } = options;
    toast.error(`${options.subject}: ${who}. Your change was not saved.`, {
        description: onOverwrite
            ? 'The page now shows the latest version.'
            : 'The page now shows the latest version. Try again.',
        duration: 20_000,
        ...(onOverwrite && {
            action: {
                label: 'Overwrite',
                onClick: () => onOverwrite(conflict.current?._version),
            },
        }),
    });
    return true;
}
