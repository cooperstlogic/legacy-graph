import { describe, expect, it } from 'vitest';
import { GRID_GAP, MIN_CARD_WIDTH, assetColumns, estimateRowHeight } from './assetGrid';

/** The narrowest grid that fits n cards of the minimum width. */
const widthFor = (n: number) => n * MIN_CARD_WIDTH + (n - 1) * GRID_GAP;

describe('assetColumns (SPECIFICATION.md §6.10)', () => {
    it('is 2 on phones and 3 on tablets, whatever the width', () => {
        for (const width of [0, 288, 358, 735]) expect(assetColumns('mobile', width)).toBe(2);
        for (const width of [0, 672, 1183]) expect(assetColumns('tablet', width)).toBe(3);
    });

    it('is as many as fit the minimum card width on desktop, from 4 to 6', () => {
        expect(assetColumns('desktop', widthFor(5) - 1)).toBe(4);
        expect(assetColumns('desktop', widthFor(5))).toBe(5);
        expect(assetColumns('desktop', widthFor(6) - 1)).toBe(5);
        expect(assetColumns('desktop', widthFor(6))).toBe(6);
        expect(assetColumns('desktop', widthFor(9))).toBe(6);
        // Never fewer than 4, also before the grid has been measured
        expect(assetColumns('desktop', widthFor(3))).toBe(4);
        expect(assetColumns('desktop', 0)).toBe(4);
    });
});

describe('estimateRowHeight', () => {
    it('grows with the card: a 4:3 picture plus its text', () => {
        const narrow = estimateRowHeight(358, 2);
        const wide = estimateRowHeight(1680, 6);
        expect(wide - narrow).toBeCloseTo(((1680 - 5 * GRID_GAP) / 6 - (358 - GRID_GAP) / 2) * 0.75, 5);
    });
});
