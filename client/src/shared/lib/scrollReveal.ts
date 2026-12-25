import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react';

/** Room left between what is shown and the edge of the part that scrolls. */
const MARGIN = 4;

/** What clips a list that drops down inside it: a dialog's body, the lightbox's details. */
const CLIPPING = '[data-slot=dialog-body], [data-dropdown-scroller]';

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
    // From md up the page isn't made shorter for the keyboard, which then covers its end
    const viewport = window.visualViewport;
    const end = Math.min(area.bottom, viewport ? viewport.offsetTop + viewport.height : Infinity);
    const down = Math.min(bottom + MARGIN - end, top - MARGIN - area.top);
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
 * scrolls clips it, so it scrolls to show the list, keeping the field in view. Escape closes the
 * list first, and the dialog only when there is none. Give the ref to the list, which must be
 * inside the field's `relative` wrapper; `content` is what the list's height depends on.
 */
export function useDropdownInDialog<T extends HTMLElement>(open: boolean, content: unknown, close: () => void): RefObject<T | null> {
    const ref = useRef<T>(null);
    const onEscape = useEffectEvent((event: KeyboardEvent) => {
        if (event.key !== 'Escape' || !ref.current?.closest(`[data-slot=dialog-content], ${CLIPPING}`)) return;
        event.preventDefault();
        event.stopPropagation();
        close();
    });
    useEffect(() => {
        if (!open) return;
        // On window, so it comes before the dialog's own listener on the document
        const listener = (event: KeyboardEvent) => onEscape(event);
        window.addEventListener('keydown', listener, true);
        return () => window.removeEventListener('keydown', listener, true);
    }, [open]);
    useLayoutEffect(() => {
        const list = ref.current;
        if (!open || !list?.closest(CLIPPING)) return;
        reveal(nearestScroller(list)!, { top: (list.parentElement ?? list).getBoundingClientRect().top, bottom: list.getBoundingClientRect().bottom });
    }, [open, content]);
    return ref;
}
