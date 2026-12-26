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

    it('says why a file or a text was refused for its size', () => {
        const refused = (code?: string) => new ApiError(413, 'Payload Too Large', { code });
        toastFailure('Upload failed.', refused('FILE_TOO_LARGE'));
        toastFailure('Failed to upload photo', refused('FST_REQ_FILE_TOO_LARGE'));
        toastFailure('Failed to save story', refused('FST_ERR_CTP_BODY_TOO_LARGE'));
        // Refused by something in front of the server, whose limit is not known
        toastFailure('Upload failed.', refused());
        expect(vi.mocked(toast.error).mock.calls).toEqual([
            ['Upload failed: the file is larger than 50 MB'], ['Failed to upload photo: the file is larger than 50 MB'],
            ['Failed to save story: it is larger than 1 MB'], ['Upload failed: it is too large'],
        ]);
    });

    it('stays quiet for a 403: AuthGate already said the role does not allow it', () => {
        toastFailure('Failed to link.', new ApiError(403, "You don't have permission to do that", { code: 'FORBIDDEN' }));
        expect(toast.error).not.toHaveBeenCalled();
    });
});
