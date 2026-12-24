import { DEFAULT_PERSON_PANELS, type PersonPanel, type PersonPanelsState } from '@/shared/store/uiStore';

// The person page's desktop columns (SPECIFICATION.md §6.5.1): which are collapsed, and the
// layout that gives the resizable group. Layouts are percentages by column id.

export type { PersonPanel, PersonPanelsState };
export type PanelLayout = Record<PersonPanel, number>;

export const PERSON_PANELS: readonly PersonPanel[] = ['identity', 'timeline', 'context'];
export const DEFAULT_PANEL_SIZES = DEFAULT_PERSON_PANELS.sizes;

/** An open column's least share of the width, in percent. Dragged well past it, it collapses. */
export const MIN_PANEL_SIZES: PanelLayout = { identity: 15, timeline: 30, context: 15 };
/** A collapsed column's strip, in px (below every minimum at desktop widths). */
export const COLLAPSED_PANEL_PX = 40;

const byPanel = <T,>(value: (panel: PersonPanel) => T): Record<PersonPanel, T> => ({
    identity: value('identity'), timeline: value('timeline'), context: value('context'),
});
const total = (sizes: PanelLayout, panels: readonly PersonPanel[]) => panels.reduce((sum, p) => sum + sizes[p], 0);

/** An open column can be collapsed unless it is the only one open. */
export function canCollapse({ collapsed }: PersonPanelsState, panel: PersonPanel): boolean {
    return !collapsed[panel] && PERSON_PANELS.some(p => p !== panel && !collapsed[p]);
}

/** Collapses an open column or expands a collapsed one; the same state when it can't. */
export function togglePanel(state: PersonPanelsState, panel: PersonPanel): PersonPanelsState {
    if (!state.collapsed[panel] && !canCollapse(state, panel)) return state;
    return { ...state, collapsed: { ...state.collapsed, [panel]: !state.collapsed[panel] } };
}

/** The layout for a state: open columns share the width in proportion to their sizes, none
 *  below its minimum (the group would take it for collapsed). A collapsed one is 0, which the
 *  group raises to its strip's width. */
export function layoutFor({ sizes, collapsed }: PersonPanelsState): PanelLayout {
    let sharing = PERSON_PANELS.filter(p => !collapsed[p]);
    let atMinimum: PersonPanel[] = [];
    for (;;) {
        const room = 100 - total(MIN_PANEL_SIZES, atMinimum);
        const share = total(sizes, sharing);
        const tooSmall = sharing.filter(p => sizes[p] * room / share < MIN_PANEL_SIZES[p]);
        if (tooSmall.length === 0) {
            return byPanel(p => collapsed[p] ? 0 : atMinimum.includes(p) ? MIN_PANEL_SIZES[p] : sizes[p] * room / share);
        }
        atMinimum = [...atMinimum, ...tooSmall];
        sharing = sharing.filter(p => !tooSmall.includes(p));
    }
}

/** Which columns a layout shows collapsed: those below their minimum (less rounding). */
export function collapsedInLayout(layout: PanelLayout): Record<PersonPanel, boolean> {
    return byPanel(p => layout[p] < MIN_PANEL_SIZES[p] - 0.5);
}

/** The state after the user has dragged to a layout. A collapsed column keeps its own size,
 *  to expand to; the open ones share the rest as dragged. */
export function applyLayout(state: PersonPanelsState, layout: PanelLayout): PersonPanelsState {
    const collapsed = collapsedInLayout(layout);
    const open = PERSON_PANELS.filter(p => !collapsed[p]);
    const share = 100 - total(state.sizes, PERSON_PANELS.filter(p => collapsed[p]));
    const dragged = total(layout, open);
    return { collapsed, sizes: byPanel(p => collapsed[p] ? state.sizes[p] : layout[p] * share / dragged) };
}
