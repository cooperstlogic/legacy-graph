import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import { COMPACT_WIDTH, pinch, zoomAt, type Point, type ViewState } from './panZoom';

/** How far a pointer moves before it is a drag and not a click (px). */
const DRAG_THRESHOLD = 5;

interface PanZoomOptions {
    minScale: number;
    maxScale: number;
    /** How far below the panel's middle the content's (0, 0) is, as a part of the panel's height. */
    originBelowMiddle?: number;
    initialView?: ViewState | null;
    /** The view to remember, once it stands still. */
    onViewChange?: (view: ViewState) => void;
    /** The user moved or zoomed the chart. */
    onUserMove?: () => void;
    /** Something drawn by React (an open preview) moves with the chart: keep the state up to date
     *  during a gesture too. */
    live?: boolean;
}

/**
 * Moving and zooming for the charts drawn as SVG, the fan chart and the pedigree: one finger or
 * the mouse pans, two fingers pinch, the wheel zooms around the pointer. The view is written
 * straight to the DOM while it changes, and to React's state once it stands still (or `live`).
 *
 * Spread `handlers` on the panel (`containerRef`), mark the SVG with `data-pan-surface` (a gesture
 * starts there or on an open preview's backdrop, not on the buttons over it) and give its content
 * group `transformGroupRef` and `transform`. A click that ends a gesture reaches nothing in the panel.
 */
export function usePanZoom({ minScale, maxScale, originBelowMiddle = 0, initialView, onViewChange, onUserMove, live = false }: PanZoomOptions) {
    const containerRef = useRef<HTMLDivElement>(null);
    const transformGroupRef = useRef<SVGGElement>(null);
    const [dims, setDims] = useState({ width: 800, height: 600, measured: false });
    const [view, setViewState] = useState<ViewState>(() => initialView ?? { scale: 1, pan: { x: 0, y: 0 } });
    const viewRef = useRef(view);
    const [isDragging, setIsDragging] = useState(false);
    const isDraggingRef = useRef(false);

    const origin = useMemo(
        () => ({ x: dims.width / 2, y: dims.height / 2 + dims.height * originBelowMiddle }),
        [dims, originBelowMiddle],
    );
    const originRef = useRef(origin);
    const transformOf = (o: Point, v: ViewState) => `translate(${o.x + v.pan.x}, ${o.y + v.pan.y}) scale(${v.scale})`;
    const draw = useCallback(() => {
        transformGroupRef.current?.setAttribute('transform', transformOf(originRef.current, viewRef.current));
    }, []);
    // React only writes the attribute when its own value changes, which can trail a gesture
    useLayoutEffect(() => { originRef.current = origin; draw(); });

    // Written to the state once it has stood still for a moment
    const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (syncTimer.current) clearTimeout(syncTimer.current); }, []);

    /** Shows another view, at once. */
    const setView = useCallback((next: ViewState) => {
        if (syncTimer.current) clearTimeout(syncTimer.current);
        viewRef.current = next;
        draw();
        setViewState(next);
    }, [draw]);

    const latest = useRef({ onViewChange, onUserMove, live });
    useEffect(() => { latest.current = { onViewChange, onUserMove, live }; });

    const moveByUser = useCallback((next: ViewState) => {
        viewRef.current = next;
        draw();
        latest.current.onUserMove?.();
        if (syncTimer.current) clearTimeout(syncTimer.current);
        if (latest.current.live) return setViewState(next);
        syncTimer.current = setTimeout(() => setViewState(viewRef.current), 150);
    }, [draw]);

    useEffect(() => {
        const timer = setTimeout(() => latest.current.onViewChange?.(view), 300);
        return () => clearTimeout(timer);
    }, [view]);

    useLayoutEffect(() => {
        const panel = containerRef.current;
        if (!panel) return;
        const measure = ({ width, height }: { width: number; height: number }) =>
            setDims({ width: Math.max(200, width), height: Math.max(200, height), measured: true });
        measure({ width: panel.clientWidth, height: panel.clientHeight });
        const observer = new ResizeObserver(([entry]) => measure(entry.contentRect));
        observer.observe(panel);
        return () => observer.disconnect();
    }, []);

    /** A point on screen, relative to the chart's origin. */
    const fromOrigin = useCallback((p: { clientX: number; clientY: number }): Point => {
        const box = containerRef.current!.getBoundingClientRect();
        return { x: p.clientX - box.left - originRef.current.x, y: p.clientY - box.top - originRef.current.y };
    }, []);

    // Not React's onWheel, which is passive: the page must not scroll or zoom
    useEffect(() => {
        const panel = containerRef.current;
        if (!panel) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            if (e.deltaY === 0) return; // sideways
            moveByUser(zoomAt(viewRef.current, fromOrigin(e), e.deltaY < 0 ? 1.05 : 1 / 1.05, minScale, maxScale));
        };
        panel.addEventListener('wheel', onWheel, { passive: false });
        return () => panel.removeEventListener('wheel', onWheel);
    }, [moveByUser, fromOrigin, minScale, maxScale]);

    // Where on screen the pointers are that are down, by id, in the order they went down. The
    // first two count. (Not relative to the origin, which moves when the panel changes size.)
    const pointers = useRef(new Map<number, { clientX: number; clientY: number }>());
    /** Where a single pointer went down, until it has moved far enough to be a drag. */
    const pressedAt = useRef<{ clientX: number; clientY: number } | null>(null);
    const suppressClick = useRef(false);

    const startGesture = useCallback(() => {
        pressedAt.current = null;
        suppressClick.current = true;
        if (isDraggingRef.current) return;
        isDraggingRef.current = true;
        setIsDragging(true);
        // Keep getting their moves outside the panel, and when what they went down on goes away
        for (const id of pointers.current.keys()) {
            try { containerRef.current?.setPointerCapture(id); } catch { /* already lifted */ }
        }
    }, []);

    const onPointerDown = useCallback((e: PointerEvent) => {
        // The first finger, or the mouse: nothing else can be down, whatever was missed
        if (e.isPrimary) {
            pointers.current.clear();
            isDraggingRef.current = false;
            suppressClick.current = false;
        }
        if (e.button !== 0 || !(e.target as Element).closest('[data-pan-surface]')) return;
        const at = { clientX: e.clientX, clientY: e.clientY };
        pointers.current.set(e.pointerId, at);
        if (pointers.current.size === 1) pressedAt.current = at;
        else startGesture();
    }, [startGesture]);

    const onPointerEnd = useCallback((e: PointerEvent) => {
        if (!pointers.current.delete(e.pointerId) || pointers.current.size > 0) return; // the rest go on
        pressedAt.current = null;
        isDraggingRef.current = false;
        setIsDragging(false);
    }, []);

    const onPointerMove = useCallback((e: PointerEvent) => {
        const from = pointers.current.get(e.pointerId);
        if (!from) return;
        // A mouse button let go outside the panel before it was a drag
        if (e.pointerType === 'mouse' && e.buttons === 0) return onPointerEnd(e);
        const to = { clientX: e.clientX, clientY: e.clientY };
        if (pointers.current.size === 1) {
            const pressed = pressedAt.current;
            if (pressed) {
                if (Math.abs(to.clientX - pressed.clientX) + Math.abs(to.clientY - pressed.clientY) <= DRAG_THRESHOLD) return;
                startGesture();
            }
            const { scale, pan } = viewRef.current;
            moveByUser({ scale, pan: { x: pan.x + to.clientX - from.clientX, y: pan.y + to.clientY - from.clientY } });
        } else {
            const [first, second] = [...pointers.current.keys()];
            const other = fromOrigin(pointers.current.get(e.pointerId === first ? second : first)!);
            if (e.pointerId === first || e.pointerId === second) {
                moveByUser(pinch(viewRef.current, [fromOrigin(from), other], [fromOrigin(to), other], minScale, maxScale));
            }
        }
        pointers.current.set(e.pointerId, to);
    }, [fromOrigin, moveByUser, startGesture, onPointerEnd, minScale, maxScale]);

    const onClickCapture = useCallback((e: MouseEvent) => {
        // A click made with the keyboard (detail 0) is never a gesture's
        if (suppressClick.current && e.detail > 0) e.stopPropagation();
        suppressClick.current = false;
    }, []);

    return {
        containerRef,
        transformGroupRef,
        dims,
        compact: dims.width < COMPACT_WIDTH,
        origin,
        scale: view.scale,
        pan: view.pan,
        transform: transformOf(origin, view),
        viewRef,
        setView,
        isDragging,
        isDraggingRef,
        handlers: { onPointerDown, onPointerMove, onPointerUp: onPointerEnd, onPointerCancel: onPointerEnd, onClickCapture },
    };
}
