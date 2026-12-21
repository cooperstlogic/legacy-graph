import { describe, it, expect, vi, afterEach } from 'vitest';
import { BREAKPOINT_QUERIES, breakpointForWidth, currentBreakpoint, subscribeBreakpoint } from './breakpoint';

describe('breakpointForWidth (SPECIFICATION.md §6.2.2 Breakpoints)', () => {
    it('is mobile below 768 px', () => {
        expect(breakpointForWidth(0)).toBe('mobile');
        expect(breakpointForWidth(390)).toBe('mobile');
        expect(breakpointForWidth(767)).toBe('mobile');
    });

    it('is tablet from 768 to 1279 px', () => {
        expect(breakpointForWidth(768)).toBe('tablet');
        expect(breakpointForWidth(820)).toBe('tablet');
        expect(breakpointForWidth(1279)).toBe('tablet');
    });

    it('is desktop from 1280 px', () => {
        expect(breakpointForWidth(1280)).toBe('desktop');
        expect(breakpointForWidth(1920)).toBe('desktop');
    });
});

/** A matchMedia whose matches follow a width the test sets. */
function fakeMatchMedia(width: { value: number }) {
    /** One entry per (query, listener) subscription. */
    const listeners = new Set<string>();
    const callbacks = new Map<string, () => void>();
    const matchMedia = vi.fn((query: string) => {
        const min = Number(/min-width:\s*(\d+)px/.exec(query)?.[1]);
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

    it('uses the md and xl media queries, no other widths', () => {
        expect(BREAKPOINT_QUERIES).toEqual({ md: '(min-width: 768px)', xl: '(min-width: 1280px)' });
    });

    it('reads the breakpoint from the media queries', () => {
        const width = { value: 390 };
        const { matchMedia } = fakeMatchMedia(width);
        vi.stubGlobal('window', { matchMedia });
        expect(currentBreakpoint()).toBe('mobile');
        width.value = 900;
        expect(currentBreakpoint()).toBe('tablet');
        width.value = 1400;
        expect(currentBreakpoint()).toBe('desktop');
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
