// The arithmetic of moving and zooming a chart (SPECIFICATION.md §6.7). Points are relative to
// the chart's origin on screen: where its content's (0, 0) is drawn while `pan` is zero.

export interface Point { x: number; y: number }

export interface ViewState {
    scale: number;
    pan: Point;
}

/** A chart is compact when its own panel is narrower than this: a container rule, not a breakpoint. */
export const COMPACT_WIDTH = 640;

/** Zooms by `factor` within the limits; what is drawn at `at` stays there. */
export function zoomAt(view: ViewState, at: Point, factor: number, minScale: number, maxScale: number): ViewState {
    const scale = Math.max(minScale, Math.min(maxScale, view.scale * factor));
    const ratio = scale / view.scale;
    return { scale, pan: { x: at.x - (at.x - view.pan.x) * ratio, y: at.y - (at.y - view.pan.y) * ratio } };
}

const middle = ([a, b]: [Point, Point]): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = ([a, b]: [Point, Point]) => Math.hypot(a.x - b.x, a.y - b.y);

/** Two fingers moved: zooms by how much further apart they are, around the point between them,
 *  and follows that point. */
export function pinch(view: ViewState, from: [Point, Point], to: [Point, Point], minScale: number, maxScale: number): ViewState {
    const was = middle(from);
    const now = middle(to);
    // Fingers can be on the same pixel
    const zoomed = zoomAt(view, was, Math.max(1, distance(to)) / Math.max(1, distance(from)), minScale, maxScale);
    return { scale: zoomed.scale, pan: { x: zoomed.pan.x + now.x - was.x, y: zoomed.pan.y + now.y - was.y } };
}

/** The centre of something drawn in a chart. */
export interface Placed extends Point { id: string }

/** The pan that keeps what is in the middle there when a chart lays its people out anew: the
 *  person nearest the middle stays where they were, or, when they are no longer shown, the
 *  nearest one who is takes the middle. */
export function panForLayout({ scale, pan }: ViewState, before: Placed[], after: Placed[]): Point {
    const focus = { x: -pan.x / scale, y: -pan.y / scale };
    const places = new Map(after.map(p => [p.id, p]));
    const byDistance = before
        .map(p => ({ p, d: Math.hypot(p.x - focus.x, p.y - focus.y) }))
        .sort((a, b) => a.d - b.d);
    const found = byDistance.findIndex(({ p }) => places.has(p.id));
    if (found < 0) return pan;
    const was = byDistance[found].p;
    const now = places.get(was.id)!;
    const offset = found === 0 ? { x: focus.x - was.x, y: focus.y - was.y } : { x: 0, y: 0 };
    return { x: -(now.x + offset.x) * scale, y: -(now.y + offset.y) * scale };
}
