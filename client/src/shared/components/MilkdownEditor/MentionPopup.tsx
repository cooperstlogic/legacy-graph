import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

/** Where the "@" being typed is on the screen. */
export interface MentionAnchor {
    left: number;
    top: number;
    bottom: number;
}

const GAP = 4;
const EDGE = 8;

/** The nearest ancestor that scrolls: the list must not cover what is outside it (the story
 *  editor's footer on phones). */
function scrollerOf(el: HTMLElement | null): HTMLElement | null {
    for (let e = el?.parentElement ?? null; e; e = e.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(e).overflowY)) return e;
    }
    return null;
}

/**
 * Keeps the @mention suggestions on screen (SPECIFICATION.md §6.9.3): inside the width, and
 * below the line being typed, or above it where there is more room (above the keyboard on
 * phones). It follows the text while the page scrolls or changes size.
 */
export function MentionPopup({ anchor, within, children }: {
    anchor: () => MentionAnchor | null;
    within: RefObject<HTMLElement | null>;
    children: ReactNode;
}) {
    const ref = useRef<HTMLDivElement>(null);

    // Every render: the list's size changes with its items
    useLayoutEffect(() => {
        const place = () => {
            const popup = ref.current;
            const at = anchor();
            if (!popup || !at) return;
            const area = scrollerOf(within.current)?.getBoundingClientRect();
            const viewport = window.visualViewport;
            const viewTop = viewport?.offsetTop ?? 0;
            const viewBottom = viewTop + (viewport?.height ?? window.innerHeight);
            const top = Math.max(viewTop, area?.top ?? 0) + GAP;
            const bottom = Math.min(viewBottom, area?.bottom ?? Infinity) - GAP;

            const below = bottom - at.bottom - GAP;
            const above = at.top - GAP - top;
            popup.style.maxHeight = '';
            const { width, height } = popup.getBoundingClientRect();
            const up = height > below && above > below;
            const room = Math.max(up ? above : below, 0);
            const shown = Math.min(height, room);
            popup.style.maxHeight = `${room}px`;
            popup.style.left = `${Math.max(EDGE, Math.min(at.left, window.innerWidth - width - EDGE))}px`;
            popup.style.top = `${up ? at.top - GAP - shown : at.bottom + GAP}px`;
        };
        place();
        window.addEventListener('scroll', place, true);
        window.addEventListener('resize', place);
        window.visualViewport?.addEventListener('resize', place);
        return () => {
            window.removeEventListener('scroll', place, true);
            window.removeEventListener('resize', place);
            window.visualViewport?.removeEventListener('resize', place);
        };
    });

    return (
        <div ref={ref} className="fixed z-[9999] flex max-w-[calc(100vw-1rem)] flex-col">
            {children}
        </div>
    );
}
