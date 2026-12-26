import { describe, it, expect } from 'vitest';
import { panForLayout, pinch, zoomAt, type Point, type ViewState } from './panZoom';

const VIEW: ViewState = { scale: 2, pan: { x: 30, y: -10 } };
/** The content drawn at a point on screen. */
const under = (v: ViewState, p: Point) => ({ x: (p.x - v.pan.x) / v.scale, y: (p.y - v.pan.y) / v.scale });

describe('zoomAt', () => {
    it('keeps what is under the pointer there, also when the chart has been moved', () => {
        const at = { x: 100, y: 50 };
        const next = zoomAt(VIEW, at, 1.5, 0.2, 5);
        expect(next.scale).toBe(3);
        expect(under(next, at)).toEqual(under(VIEW, at));
    });

    it('stops at the limits without moving', () => {
        expect(zoomAt({ ...VIEW, scale: 5 }, { x: 100, y: 50 }, 2, 0.2, 5)).toEqual({ ...VIEW, scale: 5 });
        expect(zoomAt(VIEW, { x: 0, y: 0 }, 0.001, 0.2, 5).scale).toBe(0.2);
    });
});

describe('pinch', () => {
    it('zooms by the distance and follows the point between the fingers', () => {
        const next = pinch(VIEW, [{ x: 0, y: 0 }, { x: 100, y: 0 }], [{ x: 0, y: 40 }, { x: 200, y: 40 }], 0.2, 5);
        expect(next.scale).toBe(4);
        expect(under(next, { x: 100, y: 40 })).toEqual(under(VIEW, { x: 50, y: 0 }));
    });

    it('survives two fingers on one spot', () => {
        const next = pinch(VIEW, [{ x: 5, y: 5 }, { x: 5, y: 5 }], [{ x: 5, y: 5 }, { x: 5, y: 5 }], 0.2, 5);
        expect(next).toEqual(VIEW);
    });
});

describe('panForLayout', () => {
    const wide = [{ id: 'root', x: 0, y: 0 }, { id: 'parent', x: 200, y: 40 }, { id: 'grandparent', x: 400, y: 80 }];
    const narrow = [{ id: 'root', x: 0, y: 0 }, { id: 'parent', x: 150, y: 30 }];

    it('leaves a chart that was not moved alone', () => {
        const pan = panForLayout({ scale: 1, pan: { x: 0, y: 0 } }, wide, narrow);
        expect({ x: pan.x + 0, y: pan.y + 0 }).toEqual({ x: 0, y: 0 });
    });

    it('keeps the person nearest the middle where they were', () => {
        // The parent is 10 px left of the middle at scale 2
        expect(panForLayout({ scale: 2, pan: { x: -410, y: -80 } }, wide, narrow)).toEqual({ x: -310, y: -60 });
    });

    it('takes the nearest person still shown when that one is gone', () => {
        expect(panForLayout({ scale: 1, pan: { x: -390, y: -80 } }, wide, narrow)).toEqual({ x: -150, y: -30 });
        expect(panForLayout(VIEW, wide, [])).toEqual(VIEW.pan);
    });
});
