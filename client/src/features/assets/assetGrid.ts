import type { Breakpoint } from '@/shared/lib/breakpoint';

// The gallery's columns by width (SPECIFICATION.md §6.10).

/** The narrowest a card gets on desktop before the grid drops a column (px). */
export const MIN_CARD_WIDTH = 240;
/** Between cards, across and down (px; Tailwind's gap-3 at the default font size). */
export const GRID_GAP = 12;

/** 2 columns on phones, 3 on tablets, and on desktop as many as fit the minimum card width,
 *  from 4 to 6. `width` is the grid's own. */
export function assetColumns(breakpoint: Breakpoint, width: number): number {
    if (breakpoint === 'mobile') return 2;
    if (breakpoint === 'tablet') return 3;
    const fit = Math.floor((width + GRID_GAP) / (MIN_CARD_WIDTH + GRID_GAP));
    return Math.min(6, Math.max(4, fit));
}

/** A row's height before it is measured: the 4:3 picture, a few lines of text and the gap. */
export function estimateRowHeight(width: number, columns: number): number {
    const cardWidth = (width - (columns - 1) * GRID_GAP) / columns;
    return cardWidth * 0.75 + 80 + GRID_GAP;
}
