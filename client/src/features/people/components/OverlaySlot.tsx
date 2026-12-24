import { useLayoutEffect, useRef } from 'react';

/** Moves `host` without losing the focus inside it: detaching an element blurs it. */
function move(host: HTMLElement, to: ParentNode) {
    const focused = host.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    to.append(host);
    focused?.focus({ preventScroll: true });
}

/**
 * A place for an overlay that has to change where it is in the document without being
 * remounted, which would lose what is being typed in it. The overlay is rendered into `host`
 * with a portal; the slot mounted last holds the host, and gives it back when it unmounts.
 */
export function OverlaySlot({ host }: { host: HTMLElement }) {
    const ref = useRef<HTMLDivElement>(null);
    // A layout effect: its cleanup runs while the slot is still in the document
    useLayoutEffect(() => {
        const slot = ref.current!;
        const previous = host.parentNode;
        move(host, slot);
        return () => {
            if (host.parentNode !== slot) return;
            if (previous?.isConnected) move(host, previous);
            else host.remove();
        };
    }, [host]);
    return <div ref={ref} className="contents" />;
}
