import { describe, expect, it } from 'vitest';
import { nextAnchor, topRow } from './virtualRows';

describe('topRow', () => {
    const row = { index: 7, start: 700, size: 100 };
    it('is the row at the top while at least half of it shows, else the next', () => {
        expect(topRow(row, 700, 20)).toBe(7);
        expect(topRow(row, 750, 20)).toBe(7);
        expect(topRow(row, 751, 20)).toBe(8);
    });
    it('is never past the last row', () => {
        expect(topRow(row, 799, 8)).toBe(7);
    });
});

describe('nextAnchor', () => {
    it('follows the top row as the user scrolls', () => {
        expect(nextAnchor(0, 5, 3)).toBe(15);
        expect(nextAnchor(15, 2, 3)).toBe(6);
    });
    it('keeps the item while its row is still on top, so turning a phone back and forth does not drift', () => {
        // Item 40 leads row 20 of 2; in rows of 3 it is in row 13, which starts at item 39
        expect(nextAnchor(40, 13, 3)).toBe(40);
        expect(nextAnchor(40, 20, 2)).toBe(40);
    });
});
