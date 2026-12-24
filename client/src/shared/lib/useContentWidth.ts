import { useLayoutEffect, useState, type RefObject } from 'react';

/** The width an element has for its content (without padding or scrollbar), kept up to date.
 *  0 until it has been measured. For container rules, not breakpoints (SPECIFICATION.md §6.2.2). */
export function useContentWidth(ref: RefObject<HTMLElement | null>): number {
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        const element = ref.current;
        if (!element) return;
        const { paddingLeft, paddingRight } = getComputedStyle(element);
        setWidth(element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight));
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
        observer.observe(element);
        return () => observer.disconnect();
    }, [ref]);
    return width;
}
