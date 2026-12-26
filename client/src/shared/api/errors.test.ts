import { describe, expect, it } from 'vitest';
import { ApiError, failureReason, mayHaveArrived } from './errors';

describe('failureReason', () => {
    it("gives the server's reason, says when it can't be reached, and falls back", () => {
        expect(failureReason(new ApiError(409, 'That name is taken', {}), 'Failed')).toBe('That name is taken');
        expect(failureReason(new Error('Sign-in failed (500)'), 'Failed')).toBe('Sign-in failed (500)');
        for (const message of ['Failed to fetch', 'Load failed']) {
            expect(failureReason(new TypeError(message), 'Failed')).toBe("Can't reach the server. Check your connection and try again.");
        }
        expect(failureReason(new ApiError(500, '', undefined), 'Failed')).toBe('Failed');
        expect(failureReason('odd', 'Failed')).toBe('Failed');
    });
});

describe('mayHaveArrived', () => {
    it('is true unless the server says that it did nothing', () => {
        expect(mayHaveArrived(new TypeError('Failed to fetch'))).toBe(true);
        for (const status of [500, 502, 503, 504, 524]) expect(mayHaveArrived(new ApiError(status, '', undefined)), `${status}`).toBe(true);
        expect(mayHaveArrived(new ApiError(503, '', { code: 'HYDRATION_IN_PROGRESS' }))).toBe(false);
        for (const status of [400, 401, 403, 404, 409, 413, 429]) expect(mayHaveArrived(new ApiError(status, '', {})), `${status}`).toBe(false);
    });
});
