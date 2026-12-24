import { describe, expect, it } from 'vitest';
import {
    DEFAULT_PANEL_SIZES, applyLayout, canCollapse, collapsedInLayout, layoutFor, togglePanel, type PersonPanelsState,
} from './personPanels';

const state = (over: Partial<PersonPanelsState> = {}): PersonPanelsState => ({
    sizes: DEFAULT_PANEL_SIZES,
    collapsed: { identity: false, timeline: false, context: false },
    ...over,
});
const sum = (layout: Record<string, number>) => Object.values(layout).reduce((a, b) => a + b, 0);

describe('person page panels (SPECIFICATION.md §6.5.1 Desktop)', () => {
    it('lays out the stored sizes when nothing is collapsed', () => {
        expect(layoutFor(state())).toEqual(DEFAULT_PANEL_SIZES);
        expect(sum(DEFAULT_PANEL_SIZES)).toBe(100);
    });

    it('gives a collapsed column\'s room to the others, in proportion', () => {
        const layout = layoutFor(togglePanel(state({ sizes: { identity: 20, timeline: 60, context: 20 } }), 'identity'));
        expect(layout).toEqual({ identity: 0, timeline: 75, context: 25 });
    });

    it('restores a column to the size it had', () => {
        const start = state({ sizes: { identity: 30, timeline: 40, context: 30 } });
        expect(layoutFor(togglePanel(togglePanel(start, 'timeline'), 'timeline'))).toEqual(start.sizes);
    });

    it('expands a column without squeezing another below its minimum', () => {
        // Profile dragged narrow while Context was collapsed: scaled down, it is under 15%
        const layout = layoutFor(state({ sizes: { identity: 9, timeline: 41, context: 50 } }));
        expect(layout.identity).toBe(15);
        expect(collapsedInLayout(layout)).toEqual({ identity: false, timeline: false, context: false });
        expect(sum(layout)).toBeCloseTo(100);
        // Raising one can push another under its own minimum
        const both = layoutFor(state({ sizes: { identity: 5, timeline: 31, context: 64 } }));
        expect(both).toEqual({ identity: 15, timeline: 30, context: 55 });
    });

    it('never collapses the last open column', () => {
        const two = togglePanel(togglePanel(state(), 'identity'), 'timeline');
        expect(canCollapse(two, 'context')).toBe(false);
        expect(togglePanel(two, 'context')).toBe(two);
        expect(layoutFor(two)).toEqual({ identity: 0, timeline: 0, context: 100 });
        expect(canCollapse(two, 'identity')).toBe(false);   // already collapsed
        expect(canCollapse(state(), 'timeline')).toBe(true);
    });

    it('reads collapsed columns from a layout by their minimum size', () => {
        expect(collapsedInLayout({ identity: 3.2, timeline: 68.8, context: 28 }))
            .toEqual({ identity: true, timeline: false, context: false });
        // A column at its minimum is open, rounding included
        expect(collapsedInLayout({ identity: 14.9999, timeline: 57.0001, context: 28 }).identity).toBe(false);
    });

    it('keeps dragged sizes', () => {
        const next = applyLayout(state(), { identity: 30, timeline: 45, context: 25 });
        expect(next.sizes).toEqual({ identity: 30, timeline: 45, context: 25 });
    });

    it('keeps a collapsed column\'s own size while the others are dragged', () => {
        const next = applyLayout(state({ sizes: { identity: 20, timeline: 50, context: 30 } }), { identity: 4, timeline: 48, context: 48 });
        expect(next.collapsed.identity).toBe(true);
        expect(next.sizes).toEqual({ identity: 20, timeline: 40, context: 40 });
        expect(sum(next.sizes)).toBe(100);
    });
});
