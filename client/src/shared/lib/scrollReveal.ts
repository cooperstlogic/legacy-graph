import { useLayoutEffect, useRef, type RefObject } from 'react';

/** Room left between what is shown and the edge of the part that scrolls. */
const MARGIN = 4;

/** The nearest ancestor that scrolls up and down. */
export function nearestScroller(el: Element | null): HTMLElement | null {
    for (let e = el?.parentElement ?? null; e; e = e.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
    }
    return null;
}

/** Scrolls `scroller`, and nothing else, just enough to show `bottom`, but never past `top`. */
function reveal(scroller: HTMLElement, { top, bottom }: { top: number; bottom: number }): void {
    const area = scroller.getBoundingClientRect();
    const down = Math.min(bottom + MARGIN - area.bottom, top - MARGIN - area.top);
    if (down > 0) scroller.scrollTop += down;
    else if (top < area.top) scroller.scrollTop -= area.top - top + MARGIN;
}

/** Shows the field being typed in, or the line with the cursor in an editor, once the on-screen
 *  keyboard has taken part of the space. */
export function revealFocused(): void {
    const el = document.activeElement;
    if (!(el instanceof HTMLElement) || !el.matches('input, textarea, select, [contenteditable="true"]')) return;
    const scroller = nearestScroller(el);
    if (!scroller) return;
    const selection = window.getSelection();
    const cursor = el.isContentEditable && selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null;
    // An empty line's range has no size: leave it to the browser
    if (el.isContentEditable && !cursor?.height) return;
    reveal(scroller, cursor ?? el.getBoundingClientRect());
}

/**
 * For a list that drops down from a field inside a dialog (or the asset lightbox): the part that
 * scrolls clips it, so it scrolls to show the list, keeping the field in view. Give the ref to the list, which must be
 * inside the field's `relative` wrapper; `content` is what the list's height depends on.
 */
export function useDropdownInDialog<T extends HTMLElement>(open: boolean, content: unknown): RefObject<T | null> {
    const ref = useRef<T>(null);
    useLayoutEffect(() => {
        const list = ref.current;
        if (!open || !list?.closest('[data-slot=dialog-body], [data-dropdown-scroller]')) return;
        reveal(nearestScroller(list)!, { top: (list.parentElement ?? list).getBoundingClientRect().top, bottom: list.getBoundingClientRect().bottom });
    }, [open, content]);
    return ref;
}
