import { toast } from 'sonner';
import { conflictOf, describeConflict, overwriteVersion } from '@/shared/api/versions';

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
        /** Re-send the same change with If-Match set to the current version (`*` when the
         *  server could not tell it). Without it, the toast asks the user to try again. */
        onOverwrite?: (currentVersion: string) => void;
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
                onClick: () => onOverwrite(overwriteVersion(conflict)),
            },
        }),
    });
    return true;
}
