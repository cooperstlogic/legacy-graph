import { useSyncExternalStore } from 'react';

// The client's one breakpoint set (SPECIFICATION.md §6.2.2 Breakpoints): Tailwind's md and
// xl, 768 and 1280 px at the default font size. No other viewport widths are used; rules about the space a component has (the charts'
// compact mode) are container rules, not breakpoints.

export type Breakpoint = 'mobile' | 'tablet' | 'desktop';

/** Tailwind v4's md (48rem, 768 px at the default 16 px font size) and xl (80rem, 1280 px).
 *  In rem, as Tailwind writes them: media-query rem follows the browser's default font size,
 *  so with a larger default font both move together and the hook agrees with the CSS. */
export const BREAKPOINT_QUERIES = {
    md: '(min-width: 48rem)',
    xl: '(min-width: 80rem)',
} as const;

/** The breakpoint now (mobile below md, tablet from md, desktop from xl), from the same media
 *  queries as Tailwind's md and xl variants, so the hook and the CSS agree. Desktop without a
 *  window. */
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
