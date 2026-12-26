import { describe, expect, it } from 'vitest';
import { ApiError, mayHaveArrived } from './errors';

describe('mayHaveArrived', () => {
    it('is true only when the server itself gave no answer', () => {
        expect(mayHaveArrived(new TypeError('Failed to fetch'))).toBe(true);
        for (const status of [502, 504, 524]) expect(mayHaveArrived(new ApiError(status, '', undefined)), `${status}`).toBe(true);
        for (const status of [400, 404, 409, 413, 500, 503]) expect(mayHaveArrived(new ApiError(status, '', {})), `${status}`).toBe(false);
    });
});
