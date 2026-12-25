import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';

// Rows of a virtualized list whose layout depends on the width: how many items a row holds, and
// how tall a row is (SPECIFICATION.md §6.6 and §6.10, the People and Assets lists).

/** The row counted as being on top: the one at the top edge while at least half of it shows,
 *  otherwise the next. */
export function topRow(row: { index: number; start: number; size: number }, top: number, rowCount: number): number {
    const index = row.start + row.size / 2 >= top ? row.index : row.index + 1;
    return Math.min(index, rowCount - 1);
}

/** The item to keep in view when the layout changes, now that `row` is on top. Unchanged while
 *  its own row is still on top, so changing the layout back and forth doesn't move the list. */
export function nextAnchor(anchor: number, row: number, perRow: number): number {
    return Math.floor(anchor / perRow) === row ? anchor : row * perRow;
}

interface VirtualRowsOptions {
    /** The element that scrolls. Mounted for as long as the list's component is. */
    scrollRef: RefObject<HTMLElement | null>;
    /** Names the list shown: its search, filter, sort and page. Another list starts at its top;
     *  the same one loaded again keeps its place. */
    listKey: string;
    itemCount: number;
    itemsPerRow?: number;
    /** Names the row layout. Heights measured in one layout are not used in another. */
    layout: string;
    /** A row's height until it has been measured, the space below it included. When it changes,
     *  so did the rows' real heights: they are measured afresh. */
    estimateHeight: number;
    /** What comes above the rows inside the scroller: a sticky heading, or its padding (px). */
    before?: number;
    overscan?: number;
}

/**
 * A virtualizer for such a list. Rows must have their virtual row's `key` in their React key, and
 * be measured (`ref={measureElement}`, `data-index`). When the layout, the items per row or the
 * estimated height change, every row is measured afresh and the item that was on top stays there.
 */
export function useVirtualRows({
    scrollRef, listKey, itemCount, itemsPerRow = 1, layout, estimateHeight, before = 0, overscan,
}: VirtualRowsOptions) {
    const rowCount = Math.ceil(itemCount / itemsPerRow);
    const layoutKey = `${layout}/${itemsPerRow}`;

    const virtualizer = useVirtualizer({
        count: rowCount,
        getScrollElement: () => scrollRef.current,
        estimateSize: () => estimateHeight,
        // The virtualizer keeps measured heights by key, so another layout starts without any
        getItemKey: useCallback((index: number) => `${layoutKey}:${index}`, [layoutKey]),
        scrollMargin: before,
        scrollPaddingStart: before,
        overscan,
    });

    const anchor = useRef(0);
    /** The scroll that puts the anchor back on top, while it is under way: the positions it
     *  passes through are not the user's. */
    const restoring = useRef<symbol | null>(null);

    useEffect(() => {
        const scroller = scrollRef.current;
        if (!scroller) return;
        const onScroll = () => {
            const top = scroller.scrollTop + before;
            const row = restoring.current ? undefined : virtualizer.getVirtualItemForOffset(top);
            if (row) anchor.current = nextAnchor(anchor.current, topRow(row, top, rowCount), itemsPerRow);
        };
        scroller.addEventListener('scroll', onScroll, { passive: true });
        return () => scroller.removeEventListener('scroll', onScroll);
    }, [scrollRef, virtualizer, before, rowCount, itemsPerRow]);

    // Not left to the scroll event: there is none when the list is at the top already
    const shownList = useRef(listKey);
    useLayoutEffect(() => {
        if (shownList.current === listKey) return;
        shownList.current = listKey;
        anchor.current = 0;
        restoring.current = null;
        virtualizer.scrollToOffset(0);
    }, [listKey, virtualizer]);

    const shown = useRef({ layoutKey, estimateHeight });
    useLayoutEffect(() => {
        if (shown.current.layoutKey === layoutKey && shown.current.estimateHeight === estimateHeight) return;
        shown.current = { layoutKey, estimateHeight };
        // Forgets the heights it has, measured and estimated: it doesn't notice a new estimate by
        // itself. Rows on the page report only later changes, so they are measured here.
        virtualizer.measure();
        if (rowCount === 0) return;
        const restore = Symbol();
        restoring.current = restore;
        // The scroll below makes up for what these change, so they needn't each move the scroller
        virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
        for (const element of [...virtualizer.elementsCache.values()] as HTMLElement[]) {
            if (element.isConnected) virtualizer.resizeItem(virtualizer.indexFromElement(element), element.offsetHeight);
        }
        virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined;
        virtualizer.scrollToIndex(Math.floor(anchor.current / itemsPerRow), {
            align: 'start',
            // Also called when the user scrolls away from it, or a later one replaces it
            onSettled: () => { if (restoring.current === restore) restoring.current = null; },
        });
    }, [layoutKey, estimateHeight, rowCount, itemsPerRow, virtualizer]);

    return virtualizer;
}
