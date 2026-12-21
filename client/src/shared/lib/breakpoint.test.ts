import { describe, it, expect, vi, afterEach } from 'vitest';
import { BREAKPOINT_QUERIES, currentBreakpoint, subscribeBreakpoint } from './breakpoint';

/** A matchMedia whose matches follow a width the test sets, with media-query rem at the
 *  browser's default font size (16 px unless given). */
function fakeMatchMedia(width: { value: number }, remPx = 16) {
    /** One entry per (query, listener) subscription. */
    const listeners = new Set<string>();
    const callbacks = new Map<string, () => void>();
    const matchMedia = vi.fn((query: string) => {
        const min = Number(/min-width:\s*(\d+)rem/.exec(query)?.[1]) * remPx;
        return {
            get matches() { return width.value >= min; },
            addEventListener: (_: string, l: () => void) => { listeners.add(query); callbacks.set(query, l); },
            removeEventListener: (_: string, l: () => void) => { if (callbacks.get(query) === l) { listeners.delete(query); callbacks.delete(query); } },
        };
    });
    return { matchMedia, listeners, resize: (w: number) => { width.value = w; callbacks.forEach(l => l()); } };
}

describe('currentBreakpoint and subscribeBreakpoint (useBreakpoint)', () => {
    afterEach(() => vi.unstubAllGlobals());

    it("uses Tailwind v4's md and xl media queries (48rem, 80rem), no other widths", () => {
        // rem, not px: media-query rem follows the browser's default font size, as Tailwind's
        // md and xl do, so the hook and the CSS switch at the same width
        expect(BREAKPOINT_QUERIES).toEqual({ md: '(min-width: 48rem)', xl: '(min-width: 80rem)' });
    });

    it('is mobile below 768 px, tablet from 768 px, desktop from 1280 px (16 px default font)', () => {
        const width = { value: 390 };
        const { matchMedia } = fakeMatchMedia(width);
        vi.stubGlobal('window', { matchMedia });
        for (const [w, bp] of [[390, 'mobile'], [767, 'mobile'], [768, 'tablet'], [1279, 'tablet'], [1280, 'desktop'], [1920, 'desktop']] as const) {
            width.value = w;
            expect(currentBreakpoint(), `${w} px`).toBe(bp);
        }
    });

    it('moves with a larger default font size, as the CSS does', () => {
        const width = { value: 900 };
        const { matchMedia } = fakeMatchMedia(width, 20);   // md 960 px, xl 1600 px
        vi.stubGlobal('window', { matchMedia });
        expect(currentBreakpoint()).toBe('mobile');
        width.value = 1400;
        expect(currentBreakpoint()).toBe('tablet');
    });

    it('is desktop where there is no window (no media queries to ask)', () => {
        vi.stubGlobal('window', undefined);
        expect(currentBreakpoint()).toBe('desktop');
    });

    it('calls back when either media query changes, until unsubscribed', () => {
        const width = { value: 390 };
        const { matchMedia, listeners, resize } = fakeMatchMedia(width);
        vi.stubGlobal('window', { matchMedia });
        const onChange = vi.fn();
        const unsubscribe = subscribeBreakpoint(onChange);
        expect(listeners.size).toBe(2);
        resize(900);
        expect(onChange).toHaveBeenCalled();
        unsubscribe();
        expect(listeners.size).toBe(0);
    });
});
