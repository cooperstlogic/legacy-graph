import { describe, expect, it } from 'vitest';
import { keyboardInset } from './keyboardInset';

const open = { layoutHeight: 844, height: 508, offsetTop: 0, scale: 1 };

describe('keyboardInset', () => {
    it('is what the keyboard covers', () => {
        expect(keyboardInset(open)).toBe(336);
    });
    it('is less once the browser has moved the page up to show the field', () => {
        expect(keyboardInset({ ...open, offsetTop: 200 })).toBe(136);
        expect(keyboardInset({ ...open, offsetTop: 270 })).toBe(66);
        expect(keyboardInset({ ...open, offsetTop: 330 })).toBe(6);
        expect(keyboardInset({ ...open, offsetTop: 336 })).toBe(0);
    });
    it('is 0 without a keyboard, for a browser toolbar, and while pinch-zoomed', () => {
        expect(keyboardInset({ ...open, height: 844 })).toBe(0);
        expect(keyboardInset({ ...open, height: 790 })).toBe(0);
        expect(keyboardInset({ ...open, height: 422, scale: 2 })).toBe(0);
    });
});
