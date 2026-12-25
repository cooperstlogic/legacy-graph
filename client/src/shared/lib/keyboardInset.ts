import { useEffect } from 'react';
import { revealFocused } from '@/shared/lib/scrollReveal';

// The height the on-screen keyboard takes from the page (SPECIFICATION.md §6.2.2 Dialogs).
// Phones lay the keyboard over the page: neither `dvh` nor `position: fixed` moves for it, only
// the visual viewport shrinks. What must stay in view above it uses the CSS variable set here.

/** Less than this is a browser toolbar or rounding, not a keyboard. */
const SMALLEST_KEYBOARD_PX = 80;

export interface ViewportSizes {
    /** The layout viewport's height. */
    layoutHeight: number;
    /** window.visualViewport's height, offsetTop and scale. */
    height: number;
    offsetTop: number;
    scale: number;
}

/** Pixels of the layout viewport's bottom that the keyboard covers; 0 while pinch-zoomed, when
 *  the visual viewport is small for another reason. */
export function keyboardInset({ layoutHeight, height, offsetTop, scale }: ViewportSizes): number {
    if (scale > 1.01) return 0;
    if (layoutHeight - height < SMALLEST_KEYBOARD_PX) return 0;
    // Less than the keyboard's height once the browser has moved the page up to show a field
    return Math.max(0, Math.round(layoutHeight - offsetTop - height));
}

/** Keeps `--keyboard-inset` on <html> up to date. Used once, by the app's root. */
export function useKeyboardInset(): void {
    useEffect(() => {
        const viewport = window.visualViewport;
        if (!viewport) return;
        const root = document.documentElement;
        let last = 0;
        const update = () => {
            const inset = keyboardInset({
                layoutHeight: Math.max(window.innerHeight, root.clientHeight),
                height: viewport.height, offsetTop: viewport.offsetTop, scale: viewport.scale,
            });
            root.style.setProperty('--keyboard-inset', `${inset}px`);
            // What scrolls has just become shorter
            if (inset > last) revealFocused();
            last = inset;
        };
        update();
        viewport.addEventListener('resize', update);
        viewport.addEventListener('scroll', update);
        return () => {
            viewport.removeEventListener('resize', update);
            viewport.removeEventListener('scroll', update);
            root.style.removeProperty('--keyboard-inset');
        };
    }, []);
}
