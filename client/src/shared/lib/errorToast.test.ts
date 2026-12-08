import { describe, it, expect, vi, beforeEach } from 'vitest';
import { toast } from 'sonner';
import { ApiError } from '@/shared/api/errors';
import { toastFailure } from './errorToast';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

describe('toastFailure', () => {
    beforeEach(() => vi.mocked(toast.error).mockClear());

    it('shows the failure message for an ordinary error', () => {
        toastFailure('Failed to link.', new ApiError(500, 'boom', {}));
        toastFailure('Failed to save.', new Error('network'));
        toastFailure('Failed to save.', undefined);
        expect(toast.error).toHaveBeenCalledTimes(3);
        expect(toast.error).toHaveBeenCalledWith('Failed to link.');
    });

    it('stays quiet for a 403: AuthGate already said the role does not allow it', () => {
        toastFailure('Failed to link.', new ApiError(403, "You don't have permission to do that", { code: 'FORBIDDEN' }));
        expect(toast.error).not.toHaveBeenCalled();
    });
});
