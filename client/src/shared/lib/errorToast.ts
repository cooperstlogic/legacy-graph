import { toast } from 'sonner';
import { ApiError } from '@/shared/api/errors';

/** A 403 FORBIDDEN from the API: the user's role doesn't allow the action. */
export function isForbidden(error: unknown): boolean {
    return error instanceof ApiError && error.status === 403;
}

/**
 * Show a failure toast for a request that failed, unless it was refused for the user's
 * role: AuthGate already shows "You don't have permission to do that." for every 403.
 * Something refused for its size (413) says so: trying it again won't help.
 */
export function toastFailure(message: string, error: unknown): void {
    if (isForbidden(error)) return;
    const tooLarge = error instanceof ApiError && error.status === 413;
    toast.error(tooLarge ? `${message.replace(/\.$/, '')}: ${sizeReason(error.code)}` : message);
}

/** Files and text have different limits, and something in front of the server can have its own. */
function sizeReason(code: string | undefined): string {
    switch (code) {
        case 'FILE_TOO_LARGE':
        case 'FST_REQ_FILE_TOO_LARGE': return 'the file is larger than 50 MB';
        case 'FST_ERR_CTP_BODY_TOO_LARGE': return 'it is larger than 1 MB';
        default: return 'it is too large';
    }
}
