import { useRef } from 'react';

type AutoFocusEvent = Event;
type AutoFocusHandler = ((event: AutoFocusEvent) => void) | undefined;

/**
 * Focus return for dialogs opened without a Radix `Trigger` (a controlled `open`, the usual
 * case here): Radix then returns focus to nothing, and it lands on <body>. This remembers what
 * had focus when the dialog opened and focuses it again on close, if it is still in the page.
 * A caller's own handlers run first, and one that calls preventDefault() keeps control.
 */
export function useReturnFocus(onOpenAutoFocus: AutoFocusHandler, onCloseAutoFocus: AutoFocusHandler) {
    const opener = useRef<HTMLElement | null>(null);
    return {
        onOpenAutoFocus: (event: AutoFocusEvent) => {
            // Runs before focus moves into the dialog, so this is still the opener
            opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
            onOpenAutoFocus?.(event);
        },
        onCloseAutoFocus: (event: AutoFocusEvent) => {
            onCloseAutoFocus?.(event);
            const el = opener.current;
            opener.current = null;
            if (event.defaultPrevented || !el || !el.isConnected || el === document.body) return;
            event.preventDefault();
            el.focus({ preventScroll: true });
        },
    };
}
