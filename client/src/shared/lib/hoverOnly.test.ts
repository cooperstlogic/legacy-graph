import { describe, expect, it } from 'vitest';

// SPECIFICATION.md §6.2.2 Touch rules: nothing appears only on hover. What a mouse reveals by
// hovering uses `reveal-on-hover` (index.css), which is always visible on a touch screen.

const sources = import.meta.glob('/src/**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const HOVER_REVEAL = /(group-|peer-)?hover(\/[\w-]+)?:(opacity-(?!0\b)|visible|block|flex|inline)/;
// Not `outline-hidden` or `overflow-hidden`
const HIDDEN = /(?<![\w-])(opacity-0|invisible|hidden)(?![\w-])/;

describe('hover-only controls', () => {
    it('finds the sources', () => {
        expect(Object.keys(sources).length).toBeGreaterThan(50);
    });

    it('are not revealed by a hover class of their own', () => {
        const found = Object.entries(sources).flatMap(([file, text]) =>
            text.split('\n').flatMap((line, i) => (HIDDEN.test(line) && HOVER_REVEAL.test(line) ? [`${file}:${i + 1}`] : [])));
        expect(found).toEqual([]);
    });

    it('recognizes one', () => {
        expect(HOVER_REVEAL.test('opacity-0 group-hover:opacity-100')).toBe(true);
        expect(HOVER_REVEAL.test('opacity-0 group-hover/thumb:opacity-100')).toBe(true);
        expect(HOVER_REVEAL.test('hover:bg-muted')).toBe(false);
    });
});
