import { useSyncExternalStore } from 'react';

// The client's one breakpoint set (SPECIFICATION.md §6.2.2 Breakpoints): Tailwind's md and
// xl. No other viewport widths are used; rules about the space a component has (the charts'
// compact mode) are container rules, not breakpoints.

export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

/** Tailwind's md (768 px) and xl (1280 px). */
export const BREAKPOINT_WIDTHS = { md: 768, xl: 1280 } as const;

export const BREAKPOINT_QUERIES = {
    md: `(min-width: ${BREAKPOINT_WIDTHS.md}px)`,
    xl: `(min-width: ${BREAKPOINT_WIDTHS.xl}px)`,
} as const;

/** mobile below 768 px, tablet 768–1279 px, desktop from 1280 px. */
export function breakpointForWidth(width: number): Breakpoint {
    if (width >= BREAKPOINT_WIDTHS.xl) return 'desktop';
    if (width >= BREAKPOINT_WIDTHS.md) return 'tablet';
    return 'mobile';
}

/** The breakpoint now, from the same media queries as Tailwind's md and xl variants (so the
 *  hook and the CSS never disagree, scrollbars included). Desktop without a window. */
export function currentBreakpoint(): Breakpoint {
    if (typeof window === 'undefined' || !window?.matchMedia) return 'desktop';
    if (window.matchMedia(BREAKPOINT_QUERIES.xl).matches) return 'desktop';
    if (window.matchMedia(BREAKPOINT_QUERIES.md).matches) return 'tablet';
    return 'mobile';
}

/** Calls `onChange` whenever either media query changes; returns the unsubscribe. */
export function subscribeBreakpoint(onChange: () => void): () => void {
    if (typeof window === 'undefined' || !window?.matchMedia) return () => {};
    const lists = [window.matchMedia(BREAKPOINT_QUERIES.md), window.matchMedia(BREAKPOINT_QUERIES.xl)];
    lists.forEach(list => list.addEventListener('change', onChange));
    return () => lists.forEach(list => list.removeEventListener('change', onChange));
}

/** The current breakpoint, re-rendering when the window crosses one. */
export function useBreakpoint(): Breakpoint {
    return useSyncExternalStore(subscribeBreakpoint, currentBreakpoint, () => 'desktop');
}
