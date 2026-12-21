import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

type AutoFocusHandler = ((event: Event) => void) | undefined;

interface Opened {
    opener: HTMLElement | null;
    at: string;
}

const here = () => window.location.pathname + window.location.search;

/** Rendered inside the dialog's content, so it mounts each time the dialog opens. It reads the
 *  focused element while rendering, before anything in the dialog (an autoFocus field) takes
 *  focus; Radix's own open event is skipped in that case, so it can't be used for this. */
function OpenerProbe({ into }: { into: RefObject<Opened | null> }) {
    const [opened] = useState<Opened>(() => ({
        opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
        at: here(),
    }));
    useLayoutEffect(() => { into.current = opened; }, [into, opened]);
    return null;
}

/**
 * Focus return for dialogs opened without a Radix `Trigger` (a controlled `open`, the usual
 * case here): Radix then returns focus to nothing, and it lands on <body>. This remembers what
 * had focus when the dialog opened and focuses it again on close, if it is still in the page.
 * A caller's own handler runs first, and one that calls preventDefault() keeps control.
 * If the dialog navigated (the page changed while it was open), focus is left alone, so a
 * screen reader starts on the new page rather than on a control that outlived the old one.
 *
 * Returns the close handler for the content, and a probe to render as one of its children.
 */
export function useReturnFocus(onCloseAutoFocus: AutoFocusHandler): { onCloseAutoFocus: (event: Event) => void; probe: ReactNode } {
    const opened = useRef<Opened | null>(null);
    return {
        probe: <OpenerProbe into={opened} />,
        onCloseAutoFocus: (event: Event) => {
            onCloseAutoFocus?.(event);
            const o = opened.current;
            opened.current = null;
            const el = o?.opener;
            if (event.defaultPrevented || !el || !el.isConnected || el === document.body) return;
            if (here() !== o.at) return;
            event.preventDefault();
            el.focus({ preventScroll: true });
        },
    };
}
