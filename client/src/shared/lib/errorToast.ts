import { toast } from 'sonner';
import { ApiError } from '@/shared/api/errors';

/** A 403 FORBIDDEN from the API: the user's role doesn't allow the action. */
export function isForbidden(error: unknown): boolean {
    return error instanceof ApiError && error.status === 403;
}

/**
 * Show a failure toast for a request that failed, unless it was refused for the user's
 * role: AuthGate already shows "You don't have permission to do that." for every 403.
 * A file refused for its size (413) says so: trying it again won't help.
 */
export function toastFailure(message: string, error: unknown): void {
    if (isForbidden(error)) return;
    const tooLarge = error instanceof ApiError && error.status === 413;
    toast.error(tooLarge ? `${message.replace(/\.$/, '')}: the file is larger than 50 MB` : message);
}
