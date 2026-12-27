import { test, expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import { gotoMap, still } from './fakePages';

// The Graph and Map pages by width and by touch (SPECIFICATION.md §6.2.2, §6.7 and §6.11,
// docs/responsive-plan.md step 6). API responses are faked, so the tree is the same on every
// run. Playwright has no pinch, so real touch points are sent through the DevTools protocol.

const PHONE = { width: 390, height: 844 };
const PHONE_TURNED = { width: 844, height: 390 };
type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Mode = 'force' | 'fan' | 'pedigree';

const LONG_NAME = 'Wilhelmina-Philippa Featherstonehaugh-Cholmondeley-Marjoribanks';

/** An invented ancestor tree: person 1 is the focal person, and 2n and 2n+1 are the parents of n. */
const PEOPLE = 31;
const id = (n: number) => `N_tree-${n}`;
const label = (n: number) => (n === 2 ? LONG_NAME : `Person Number${n}`);
const nodesOf = (people: number) => Array.from({ length: people }, (_, i) => i + 1).map(n => ({
    id: id(n), label: label(n), sex: n % 2 ? 'F' : 'M', birthYear: 2000 - 30 * Math.floor(Math.log2(n)),
    deathYear: null as number | null, birthPlace: null, deathPlace: null, primaryAsset: null,
}));
const edgesOf = (nodes: { id: string }[]) => nodes.slice(1).map((node, i) => ({ source: id(Math.floor((i + 2) / 2)), target: node.id, type: 'parent_child' }));
const NODES = nodesOf(PEOPLE);
const EDGES = edgesOf(NODES);

const PLACE = { lat: 64.15, lng: -21.94 };
const EVENTS = Array.from({ length: 14 }, (_, i) => ({
    id: `event-${i}`, person_id: id(i + 1), person_name: label(i + 1), type: 'birth', ...PLACE,
    sort_date: `${1850 + i * 10}-01-01`, sort_end_date: null, has_assets: false, place_name: 'Springfield',
}));

async function fakeApi(page: Page, { nodes = NODES, edges = EDGES, events = EVENTS } = {}) {
    await page.route(url => url.pathname === '/api/graph', route => route.fulfill({ json: { nodes, edges } }));
    await page.route(url => url.pathname === '/api/map/events', route => route.fulfill({
        json: { events, extent: events.length ? { minDate: '1850-01-01', maxDate: '1980-01-01', bbox: [-22, 64, -21, 65] } : { minDate: null, maxDate: null, bbox: null } },
    }));
}

/** Opens the Graph with this mode and focal person, as if chosen on an earlier visit. */
async function openGraph(page: Page, size: Size, mode: Mode, focal: string | null = id(1)) {
    await page.addInitScript(({ mode, focal }) => {
        if (localStorage.getItem('dashboard-state-v1')) return; // a reload keeps what the page saved
        localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode: mode }));
        localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: focal }, version: 1 }));
    }, { mode, focal });
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(modeButton(page, mode)).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

const MODES: Record<Mode, string> = { force: 'Force Graph', fan: 'Fan Chart', pedigree: 'Pedigree' };
const modeButton = (page: Page, mode: Mode) => page.getByRole('button', { name: MODES[mode], exact: true });
const chart = (page: Page, mode: Mode) => (mode === 'force' ? page.locator('canvas').first() : page.getByTestId(mode === 'fan' ? 'fan-chart-svg' : 'pedigree-svg'));
const toolbar = (page: Page) => page.getByTestId('page-toolbar');
const chips = (page: Page) => toolbar(page).locator('[data-scroll-x]');
const picker = (page: Page) => page.getByPlaceholder('Focal person…');
const card = (page: Page, n: number) => chart(page, 'pedigree').locator(`[data-person-id="${id(n)}"]`);
const preview = (page: Page) => page.getByTestId('person-preview-sheet').or(page.getByTestId('person-preview-popover'));

/** What the element's centre shows is the element itself: not covered, clipped or off screen. */
async function expectUncovered(locator: Locator) {
    await expect.poll(() => locator.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    })).toBe(true);
}

const centreOf = async (locator: Locator): Promise<Point> => {
    const b = (await locator.boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

/** The fan chart's or pedigree's zoom and position, once they stand still. */
async function view(page: Page, mode: 'fan' | 'pedigree') {
    const read = () => chart(page, mode).locator('> g').evaluate((g) => {
        const m = (g as SVGGElement).transform.baseVal.consolidate()!.matrix;
        return { k: m.a, x: m.e, y: m.f };
    });
    // The first read is at once, the next ones 250 ms apart
    let last: Awaited<ReturnType<typeof read>> | null = null;
    await expect.poll(async () => { const was = last; last = await read(); return was && last.k === was.k && last.x === was.x && last.y === was.y; }, { intervals: [250] }).toBe(true);
    return last!;
}

/** The force graph's saved zoom and centre. */
const forceZoom = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-state-v1')!).zoom as { k: number; cx: number; cy: number } | null);

/** Waits until the force graph's layout and camera have stopped; returns its zoom and centre. */
async function forceStill(page: Page) {
    let last = '';
    const read = () => page.evaluate(() => { const { zoom, positions } = JSON.parse(localStorage.getItem('dashboard-state-v1')!); return zoom && JSON.stringify({ zoom, positions }); });
    await expect.poll(async () => { const was = last; last = await read(); return !!last && last === was; }, { timeout: 20_000, intervals: [600] }).toBe(true);
    return (await forceZoom(page))!;
}

/** Finds person 5 in the force graph, which brings them to the middle; returns the zoom and centre. */
async function bringToMiddle(page: Page) {
    const find = page.getByPlaceholder('Find person…');
    // Again if they weren't in the middle in the end: people move while the graph is laid out
    await expect(async () => {
        await page.getByTitle('Reset view').click();
        await expect.poll(async () => (await forceZoom(page))?.k ?? 9).toBeLessThan(2.7);
        await find.fill('Number5');
        await page.getByTestId('find-person-results').getByRole('button').first().click();
        await find.blur();
        await expect.poll(async () => (await forceZoom(page))!.k).toBeCloseTo(2.8, 3);
        const { cy } = await forceStill(page);
        const y = await page.evaluate(person => JSON.parse(localStorage.getItem('dashboard-state-v1')!).positions[person].y as number, id(5));
        expect(Math.abs(cy - y)).toBeLessThan(1);
    }).toPass({ timeout: 40_000 });
    return (await forceZoom(page))!;
}

/** Fingers on the screen. */
async function fingers(page: Page) {
    const cdp: CDPSession = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: Point[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, i) => ({ ...p, id: i })) });
    return {
        async tap(p: Point) { await send('touchStart', [p]); await send('touchEnd', []); },
        async drag(from: Point, by: Point) {
            await send('touchStart', [from]);
            for (let i = 1; i <= 8; i++) await send('touchMove', [{ x: from.x + by.x * i / 8, y: from.y + by.y * i / 8 }]);
            await send('touchEnd', []);
        },
        async twoFingerTap(first: Point, second: Point) {
            await send('touchStart', [first]);
            await send('touchStart', [first, second]);
            await send('touchEnd', [second]);
            await send('touchEnd', []);
        },
        /** Two fingers, `from` apart, moved to `to` apart around `centre`, then lifted one by one. */
        async pinch(centre: Point, from: number, to: number) {
            const at = (d: number) => [{ x: centre.x - d / 2, y: centre.y }, { x: centre.x + d / 2, y: centre.y }];
            await send('touchStart', at(from).slice(0, 1));
            await send('touchStart', at(from));
            for (let i = 1; i <= 8; i++) await send('touchMove', at(from + (to - from) * i / 8));
            await send('touchEnd', at(to).slice(0, 1));
            await send('touchEnd', []);
        },
    };
}

test.describe('Toolbar on phones', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

    for (const mode of ['force', 'fan', 'pedigree'] as const) {
        for (const width of [320, 390, 767]) {
            test(`${mode}: the pickers have their own row, and the mode icons are all in view (${width} px)`, async ({ page }) => {
                await fakeApi(page);
                await openGraph(page, { width, height: 844 }, mode);
                await expect(picker(page)).toHaveValue(label(1));
                // Not in the chip row, which would clip their lists
                await expect(chips(page).getByRole('textbox')).toHaveCount(0);
                const find = toolbar(page).getByPlaceholder('Find person…');
                await expect(find).toHaveCount(mode === 'force' ? 1 : 0);
                const row = (await toolbar(page).boundingBox())!;
                const first = (await picker(page).boundingBox())!;
                // (beside the button that clears it, 44 px wide on a touch screen)
                expect(first.width, 'the picker uses the width').toBeGreaterThan(row.width * (mode === 'force' ? 0.2 : 0.65));
                for (const m of ['force', 'fan', 'pedigree'] as const) {
                    await expect(modeButton(page, m)).toHaveText('');
                    await expect(modeButton(page, m)).toHaveAttribute('aria-pressed', String(m === mode));
                    await expect(modeButton(page, m)).toBeInViewport({ ratio: 1 });
                }
                await expect(page.getByTitle('Reset view')).toBeInViewport({ ratio: 1 });
                // Its list isn't clipped, and long names fit in the page
                await picker(page).click();
                const long = toolbar(page).getByRole('button', { name: LONG_NAME });
                await expectUncovered(long);
                const box = (await long.boundingBox())!;
                expect(box.x).toBeGreaterThanOrEqual(0);
                expect(box.x + box.width).toBeLessThanOrEqual(width);
                await long.click();
                await expect(picker(page)).toHaveValue(LONG_NAME);
            });
        }
    }

    test('Map: the focal person is above the chips, and both work', async ({ page }) => {
        await fakeApi(page);
        await gotoMap(page);
        await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
        await expect(chips(page).getByRole('textbox')).toHaveCount(0);
        expect((await picker(page).boundingBox())!.width).toBeGreaterThan(PHONE.width * 0.7);
        await picker(page).click();
        const person = toolbar(page).getByRole('button', { name: 'Person Number3 ' });
        await expectUncovered(person);
        await person.click();
        await chips(page).getByRole('button', { name: 'Focal person' }).click();
        await expect(page).toHaveURL(/scope=focal/);
        await chips(page).getByRole('button', { name: 'Event type filter' }).click();
        await expect(page.getByRole('checkbox', { name: 'birth' })).toBeVisible();
    });

    test('an empty tree', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await fakeApi(page, { nodes: [], edges: [], events: [] });
        await openGraph(page, PHONE, 'force', null);
        await expect(page.getByText('No people yet')).toBeVisible();
        for (const mode of ['fan', 'pedigree', 'force'] as const) {
            await modeButton(page, mode).click();
            await expect(modeButton(page, mode)).toHaveAttribute('aria-pressed', 'true');
            await page.setViewportSize(mode === 'fan' ? PHONE_TURNED : PHONE);
        }
        await expect(page.getByRole('button', { name: 'Legend' })).toHaveCount(0);
        expect(errors).toEqual([]);
    });
});

test('from md up the mode buttons have labels, and the pickers are in the top bar', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, PHONE, 'force');
    for (const width of [768, 844, 1279, 1280]) {
        await page.setViewportSize({ width, height: 700 });
        for (const m of ['force', 'fan', 'pedigree'] as const) await expect(modeButton(page, m)).toHaveText(MODES[m]);
        await expect(page.getByRole('banner').getByPlaceholder('Focal person…')).toBeVisible();
    }
});

for (const [mode, name, entry] of [['force', 'Legend', 'Parent–child'], ['fan', 'Lineage', 'Paternal']] as const) {
    test(`${mode}: the legend is collapsed in a narrow panel, and the choice is remembered`, async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, PHONE, mode);
        const legend = page.getByRole('button', { name, exact: true });
        const row = page.getByText(entry, { exact: true });
        await expect(legend).toHaveAttribute('aria-expanded', 'false');
        await expect(row).toHaveCount(0);
        // Open by itself where there is room
        await page.setViewportSize({ width: 1280, height: 800 });
        await expect(legend).toHaveAttribute('aria-expanded', 'true');
        await expect(row).toBeVisible();
        await legend.click();
        await expect(row).toHaveCount(0);
        await page.reload();
        await expect(legend).toHaveAttribute('aria-expanded', 'false');
        await legend.click();
        await page.setViewportSize(PHONE);
        await expect(row).toBeVisible();
        await expectUncovered(legend);
    });
}

test.describe('Compact charts', () => {
    // Both below md, where the panel has the window's whole width
    for (const [width, compact] of [[639, true], [640, false]] as const) {
        test(`a ${width} px panel is ${compact ? '' : 'not '}compact, whatever the window`, async ({ page }) => {
            await fakeApi(page);
            await openGraph(page, { width, height: 800 }, 'pedigree');
            await expect(card(page, 1)).toBeVisible();
            await expect(card(page, 4)).toHaveCount(1);
            // 2 generations of ancestors in a compact chart, otherwise 3
            await expect(card(page, 8)).toHaveCount(compact ? 0 : 1);
            await card(page, 1).click();
            await expect(page.getByTestId(compact ? 'person-preview-sheet' : 'person-preview-popover')).toBeVisible();
            await page.mouse.click(5, 790 - 300);
            await expect(preview(page)).toHaveCount(0);
            await modeButton(page, 'fan').click();
            await chart(page, 'fan').locator('[data-arc-id="1:0"]').click();
            await expect(page.getByTestId(compact ? 'person-preview-sheet' : 'person-preview-popover')).toBeVisible();
        });
    }
});

test('a phone turned sideways: the whole force graph is on screen', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, PHONE_TURNED, 'force');
    await expect.poll(async () => { const b = (await chart(page, 'force').boundingBox())!; return b.y + b.height; }).toBeLessThanOrEqual(PHONE_TURNED.height);
});

test.describe('Touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

    for (const mode of ['fan', 'pedigree'] as const) {
        test(`${mode}: pinch zooms around the fingers, one finger pans, a tap opens the preview`, async ({ page }) => {
            await fakeApi(page);
            await openGraph(page, PHONE, mode);
            const target = mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:1"]') : card(page, 1);
            await expect(target).toBeVisible();
            const touch = await fingers(page);
            const start = await view(page, mode);

            // One finger, starting on a person: pans, and opens nothing
            const on = await centreOf(target);
            await touch.drag(on, { x: 60, y: 40 });
            const panned = await view(page, mode);
            expect(panned.k).toBe(start.k);
            expect(panned.x - start.x).toBeCloseTo(60, 0);
            expect(panned.y - start.y).toBeCloseTo(40, 0);
            await expect(preview(page)).toHaveCount(0);

            // Two fingers: twice as far apart is twice as large, and what is between them stays there
            const centre = { x: 200, y: 450 };
            await touch.pinch(centre, 80, 160);
            const zoomed = await view(page, mode);
            expect(zoomed.k / panned.k).toBeCloseTo(2, 1);
            const box = (await chart(page, mode).boundingBox())!;
            const under = (v: typeof start) => ({ x: (centre.x - box.x - v.x) / v.k, y: (centre.y - box.y - v.y) / v.k });
            expect(under(zoomed).x).toBeCloseTo(under(panned).x, -1);
            expect(under(zoomed).y).toBeCloseTo(under(panned).y, -1);
            await expect(preview(page)).toHaveCount(0);

            await touch.pinch(centre, 160, 80);
            expect((await view(page, mode)).k / panned.k).toBeCloseTo(1, 1);
            // Still zoomed to the page itself 1:1
            expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);

            await touch.tap(await centreOf(target));
            await expect(page.getByTestId('person-preview-sheet')).toBeVisible();
        });
    }

    for (const mode of ['fan', 'pedigree'] as const) {
        test(`${mode}: a pen that sends no touches pans, opens and closes the preview, also after a pinch`, async ({ page }) => {
            await fakeApi(page);
            await openGraph(page, PHONE, mode);
            const target = mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:1"]') : card(page, 1);
            await expect(target).toBeVisible();
            const touch = await fingers(page);
            const cdp = await page.context().newCDPSession(page);
            const pen = (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', p: Point) =>
                cdp.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
            for (let i = 0; i < 2; i++) {
                await touch.pinch({ x: 200, y: 450 }, 80, 80);
                const start = await view(page, mode);
                const on = await centreOf(target);
                await pen('mousePressed', on);
                for (let n = 1; n <= 8; n++) await pen('mouseMoved', { x: on.x + n * 5, y: on.y });
                await pen('mouseReleased', { x: on.x + 40, y: on.y });
                expect((await view(page, mode)).x - start.x).toBeCloseTo(40, 0);
                await expect(preview(page)).toHaveCount(0);

                await touch.pinch({ x: 200, y: 450 }, 80, 80);
                const at = await centreOf(target);
                await pen('mousePressed', at);
                await pen('mouseReleased', at);
                await expect(page.getByTestId('person-preview-sheet')).toBeVisible();
                await still(page);
                await touch.pinch({ x: 200, y: 250 }, 80, 80);
                await expect(preview(page)).toBeVisible();
                await pen('mousePressed', { x: 30, y: 200 });
                await pen('mouseReleased', { x: 30, y: 200 });
                await expect(preview(page)).toHaveCount(0);
            }
        });
    }

    test('force: fingers on a person pan and pinch, a tap opens the preview, which follows a turn', async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, PHONE, 'force');
        await expect(chart(page, 'force')).toBeVisible();
        const start = await bringToMiddle(page);
        const middle = async () => { const b = (await chart(page, 'force').boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
        const at = await middle();
        const touch = await fingers(page);

        await touch.drag(at, { x: 0, y: 70 });
        const panned = await forceStill(page);
        expect((start.cy - panned.cy) * start.k).toBeCloseTo(70, -1);
        await expect(preview(page)).toHaveCount(0);
        // Nor the card a mouse gets by hovering
        await expect(page.getByTestId('person-hover-card')).toHaveCount(0);
        // Again, now that a person was touched last: they must not be what moves
        await touch.drag({ x: at.x, y: at.y + 70 }, { x: 0, y: -70 });
        expect((await forceStill(page)).cy).toBeCloseTo(start.cy, 0);

        // The first finger on the person
        await touch.pinch({ x: at.x + 30, y: at.y }, 60, 120);
        const zoomed = await forceStill(page);
        expect(zoomed.k / start.k).toBeCloseTo(2, 1);
        await touch.pinch({ x: at.x + 60, y: at.y }, 120, 60);
        await forceStill(page);
        await expect(preview(page)).toHaveCount(0);

        await bringToMiddle(page);
        await touch.twoFingerTap({ x: at.x - 120, y: at.y + 150 }, at);
        await page.waitForTimeout(300);
        await expect(preview(page)).toHaveCount(0);
        await touch.tap(at);
        await expect(page.getByTestId('person-preview-sheet')).toContainText('Number5');

        // Fingers move and zoom the graph with the preview open; only a tap closes it
        const sheet = page.getByTestId('person-preview-sheet');
        const open = await forceStill(page);
        await touch.drag({ x: at.x - 60, y: at.y - 120 }, { x: 0, y: 70 });
        const dragged = await forceStill(page);
        expect((open.cy - dragged.cy) * open.k).toBeCloseTo(70, -1);
        await touch.drag({ x: at.x, y: at.y + 70 }, { x: 0, y: -70 });
        expect((await forceStill(page)).cy).toBeCloseTo(open.cy, 0);
        await touch.pinch({ x: at.x, y: at.y - 100 }, 60, 120);
        expect((await forceStill(page)).k / open.k).toBeCloseTo(2, 1);
        await touch.pinch({ x: at.x, y: at.y - 100 }, 120, 60);
        await forceStill(page);
        await touch.twoFingerTap({ x: at.x - 120, y: at.y - 150 }, at);
        await page.waitForTimeout(300);
        await expect(sheet).toContainText('Number5');
        await touch.tap({ x: at.x - 120, y: at.y - 150 });
        await expect(sheet).toHaveCount(0);
        await bringToMiddle(page);
        await touch.tap(at);
        await expect(sheet).toContainText('Number5');

        await page.setViewportSize(PHONE_TURNED);
        const popover = page.getByTestId('person-preview-popover');
        await expect(popover).toBeInViewport({ ratio: 1 });
        // Beside the person, who is still in the middle
        const now = await middle();
        await expect.poll(async () => Math.abs((await popover.boundingBox())!.x - now.x)).toBeLessThan(40);
    });
});

test.describe('Touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

    for (const mode of ['force', 'fan', 'pedigree'] as const) {
        test(`${mode}: pinching with a preview open doesn't zoom the page`, async ({ page }) => {
            await fakeApi(page);
            await openGraph(page, PHONE, mode);
            const touch = await fingers(page);
            if (mode === 'force') {
                await bringToMiddle(page);
                await touch.tap(await centreOf(page.locator('canvas').first()));
            } else {
                await touch.tap(await centreOf(mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:0"]') : card(page, 1)));
            }
            await expect(preview(page)).toBeVisible();
            await touch.pinch({ x: 195, y: 350 }, 80, 240);
            await page.waitForTimeout(300);
            expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
        });
    }
});

test('force: the wheel zooms the graph under the open legend', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'force');
    const before = await forceStill(page);
    const at = await centreOf(page.getByText('Parent–child', { exact: true }));
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -200);
    await expect.poll(async () => (await forceZoom(page))!.k).toBeGreaterThan(before.k);
});

test('fan: another focal person is shown from the start position', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'fan');
    await expect(chart(page, 'fan').locator('[data-arc-id="1:0"]')).toBeVisible();
    const start = await view(page, 'fan');
    await page.mouse.move(300, 700);
    await page.mouse.down();
    await page.mouse.move(420, 640, { steps: 5 });
    await page.mouse.up();
    expect((await view(page, 'fan')).x).toBeCloseTo(start.x + 120, 0);
    await picker(page).click();
    await page.getByRole('banner').getByRole('button', { name: 'Person Number3 ' }).click();
    await expect(picker(page)).toHaveValue(label(3));
    const now = await view(page, 'fan');
    expect({ x: now.x, y: now.y }).toEqual({ x: start.x, y: start.y });
});

test('fan: an open preview stays at its person when the window changes', async ({ page }) => {
    await fakeApi(page);
    const low = { width: 1280, height: 480 };
    await openGraph(page, low, 'fan');
    const arc = chart(page, 'fan').locator('[data-arc-id="1:0"]');
    const place = async () => {
        await preview(page).evaluate(e => Promise.all(e.getAnimations({ subtree: true }).map(a => a.finished)));
        const { x, y } = (await preview(page).boundingBox())!;
        return { x: Math.round(x), y: Math.round(y) };
    };
    // Where it belongs in the low window
    await view(page, 'fan');
    await arc.click();
    await expect(preview(page)).toBeVisible();
    const right = await place();
    await page.mouse.click(300, 440);
    await expect(preview(page)).toHaveCount(0);

    // Opened in a high one, at the same zoom
    await page.setViewportSize({ width: 1280, height: 800 });
    await view(page, 'fan');
    await arc.click();
    await expect(preview(page)).toBeVisible();
    expect(await place()).not.toEqual(right);
    await page.setViewportSize(low);
    await expect.poll(place).toEqual(right);
});

test('a chart that changes size during a drag goes on from where it is', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'pedigree');
    await expect(card(page, 1)).toBeVisible();
    await page.mouse.move(600, 700);
    await page.mouse.down();
    await page.mouse.move(640, 700, { steps: 4 });
    const before = await view(page, 'pedigree');
    await page.setViewportSize({ width: 1280, height: 700 });
    await expect.poll(async () => (await view(page, 'pedigree')).y).toBe(before.y - 50);
    await page.mouse.move(650, 700);
    const after = await view(page, 'pedigree');
    expect({ x: after.x, y: after.y }).toEqual({ x: before.x + 10, y: before.y - 50 });
    await page.mouse.up();
});

for (const mode of ['fan', 'pedigree'] as const) {
    test(`${mode}: the wheel zooms around the pointer, also after moving the chart`, async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, { width: 1280, height: 800 }, mode);
        await expect(chart(page, mode)).toBeVisible();
        const box = (await chart(page, mode).boundingBox())!;
        const at = { x: box.x + 200, y: box.y + 200 };
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x + 150, at.y + 100, { steps: 5 });
        await page.mouse.up();
        const before = await view(page, mode);
        for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -100);
        await expect.poll(async () => (await view(page, mode)).k).toBeGreaterThan(before.k * 1.3);
        const after = await view(page, mode);
        const under = (v: typeof before) => ({ x: (350 - v.x) / v.k, y: (300 - v.y) / v.k });
        expect(under(after).x).toBeCloseTo(under(before).x, 0);
        expect(under(after).y).toBeCloseTo(under(before).y, 0);
    });
}

test('fan: the whole fan is in view the first time, also when the person was picked elsewhere', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, PHONE, 'force', null);
    // Long enough for the page to have saved everything it saves by itself
    await page.waitForTimeout(1000);
    await gotoMap(page);
    await picker(page).click();
    await toolbar(page).getByRole('button', { name: 'Person Number1 ' }).click();
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await page.getByRole('link', { name: 'Graph' }).click();
    await modeButton(page, 'fan').click();
    await expect(chart(page, 'fan').locator('[data-arc-id="1:0"]')).toBeVisible();
    await view(page, 'fan');
    const outside = await chart(page, 'fan').locator('[data-arc-id]').evaluateAll(arcs =>
        arcs.filter((a) => { const b = a.getBoundingClientRect(); return b.left < 0 || b.right > innerWidth; }).length);
    expect(outside).toBe(0);
});

test('fan: until it is moved, it is fitted to its generations and its size', async ({ page }) => {
    const nodes = nodesOf(127);
    await fakeApi(page, { nodes, edges: edgesOf(nodes) });
    await openGraph(page, PHONE, 'fan');
    const arcs = chart(page, 'fan').locator('[data-arc-id]');
    const generations = async (n: number, people: number) => {
        await page.getByRole('button', { name: String(n), exact: true }).click();
        await expect(arcs).toHaveCount(people);
    };
    const outside = () => arcs.evaluateAll((all) => {
        const panel = all[0].closest('svg')!.getBoundingClientRect();
        return all.filter((a) => { const b = a.getBoundingClientRect(); return b.left < panel.left || b.right > panel.right || b.top < panel.top; }).length;
    });
    await generations(3, 14);
    const small = await view(page, 'fan');
    await generations(6, 126);
    await view(page, 'fan');
    expect(await outside()).toBe(0);
    await page.setViewportSize(PHONE_TURNED);
    await view(page, 'fan');
    expect(await outside(), 'turned').toBe(0);
    await page.setViewportSize(PHONE);
    await view(page, 'fan');
    expect(await outside(), 'turned back').toBe(0);
    await generations(3, 14);
    expect(await view(page, 'fan')).toEqual(small);
    // Moved, it keeps its zoom
    const { width, height } = PHONE;
    await page.mouse.move(width / 2, height - 200);
    await page.mouse.down();
    await page.mouse.move(width / 2 + 30, height - 200, { steps: 3 });
    await page.mouse.up();
    await generations(6, 126);
    expect((await view(page, 'fan')).k).toBe(small.k);
});

test('fan: a drag right after Reset view goes on undisturbed', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'fan');
    await expect(chart(page, 'fan').locator('[data-arc-id="1:0"]')).toBeVisible();
    const start = await view(page, 'fan');
    const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-state-v1')!).fanView?.pan.x);
    await page.mouse.move(400, 700);
    await page.mouse.down();
    await page.mouse.move(500, 700, { steps: 5 });
    await page.mouse.up();
    await expect.poll(saved).toBe(100);
    await page.reload();
    await expect.poll(async () => (await view(page, 'fan')).x).toBe(start.x + 100);
    await page.getByTitle('Reset view').click();
    await page.mouse.move(400, 700);
    await page.mouse.down();
    // Longer than it takes to save the reset view
    for (let i = 1; i <= 12; i++) {
        await page.mouse.move(400 + 10 * i, 700);
        await page.waitForTimeout(50);
    }
    await page.mouse.up();
    expect((await view(page, 'fan')).x).toBe(start.x + 120);
});

for (const mode of ['fan', 'pedigree'] as const) {
    test(`${mode}: a person picked on the Map is shown from the start position, the same person where they were`, async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, { width: 1280, height: 800 }, mode);
        const first = mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:0"]') : card(page, 1);
        await expect(first).toBeVisible();
        const start = await view(page, mode);
        await page.mouse.move(400, 700);
        await page.mouse.down();
        await page.mouse.move(250, 620, { steps: 5 });
        await page.mouse.up();
        // A sideways scroll is not a zoom
        await page.mouse.wheel(40, 0);
        const moved = await view(page, mode);
        expect(moved).toEqual({ k: start.k, x: start.x - 150, y: start.y - 80 });
        await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem('dashboard-state-v1')!)[key]?.pan.x, `${mode}View`)).toBe(-150);

        const visitMap = async (pick?: string) => {
            await page.getByRole('link', { name: 'Map', exact: true }).click();
            await expect(page.getByRole('button', { name: 'Play' })).toBeVisible();
            if (pick) {
                await picker(page).click();
                await page.getByRole('banner').getByRole('button', { name: `${pick} ` }).click();
                await expect(picker(page)).toHaveValue(pick);
            }
            await page.getByRole('link', { name: 'Graph', exact: true }).click();
            await expect(chart(page, mode)).toBeVisible();
            return view(page, mode);
        };
        expect(await visitMap()).toEqual(moved);
        // Also when that person is picked again
        expect(await visitMap(label(1))).toEqual(moved);
        await picker(page).click();
        await page.getByRole('banner').getByRole('button', { name: `${label(1)} ` }).click();
        await page.waitForTimeout(600); // longer than it takes to save
        await page.reload();
        await expect(first).toBeVisible();
        expect(await view(page, mode)).toEqual(moved);
        const other = await visitMap(label(3));
        expect({ x: other.x, y: other.y }).toEqual({ x: start.x, y: start.y });
    });
}

for (const mode of ['fan', 'pedigree'] as const) {
    test(`${mode}: the chart can be moved while a preview is open, which follows it`, async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, { width: 1280, height: 800 }, mode);
        await (mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:0"]') : card(page, 1)).click();
        await expect(preview(page)).toBeVisible();
        const before = await view(page, mode);
        // It grows a little as it opens
        await preview(page).evaluate(e => Promise.all(e.getAnimations({ subtree: true }).map(a => a.finished)));
        const was = (await preview(page).boundingBox())!;
        await page.mouse.move(400, 650);
        await page.mouse.down();
        await page.mouse.move(460, 620, { steps: 5 });
        await page.mouse.up();
        // Nor does the drag select the page's text
        expect(await page.evaluate(() => getSelection()!.toString())).toBe('');
        const after = await view(page, mode);
        expect({ x: Math.round(after.x - before.x), y: Math.round(after.y - before.y) }).toEqual({ x: 60, y: -30 });
        await expect.poll(async () => Math.round((await preview(page).boundingBox())!.x - was.x)).toBe(60);
        await page.mouse.click(400, 650);
        await expect(preview(page)).toHaveCount(0);
    });
}

for (const mode of ['fan', 'pedigree'] as const) {
    test(`${mode}: an open preview moves along with a drag, not after it`, async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, { width: 1280, height: 800 }, mode);
        await view(page, mode);
        await (mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:0"]') : card(page, 1)).click();
        await expect(preview(page)).toBeVisible();
        // How far the preview is from the chart's origin, once the last move has been drawn
        const apart = () => chart(page, mode).locator('> g').evaluate(async (g) => {
            await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
            const card = document.querySelector<HTMLElement>('[data-testid="person-preview-popover"]')!;
            return Math.round(card.offsetLeft - (g as SVGGElement).transform.baseVal.consolidate()!.matrix.e);
        });
        const start = await apart();
        await page.mouse.move(400, 650);
        await page.mouse.down();
        for (let i = 1; i <= 6; i++) {
            await page.mouse.move(400 - 20 * i, 650);
            expect(await apart(), `move ${i}`).toBe(start);
        }
        await page.mouse.up();
    });
}

/** Where the open preview is, once the last move has been drawn. */
const previewAt = async (page: Page) => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
    // Not its bounding box, which grows while the preview opens
    return page.getByTestId('person-preview-popover').evaluate((e: HTMLElement) => ({ x: e.offsetLeft, y: e.offsetTop }));
};

test('force: with a preview open, a drag and the wheel move the graph and the preview with it; a click closes it', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'force');
    const start = await bringToMiddle(page);
    const box = (await chart(page, 'force').boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(at.x, at.y + 4);
    await expect(page.getByTestId('person-hover-card')).toBeVisible();
    await page.mouse.click(at.x, at.y + 4);
    await expect(preview(page)).toContainText('Number5');
    const opened = await previewAt(page);

    // From beside the person, and from the person, who must not be what moves
    let moved = { x: 0, y: 0 };
    for (const from of [{ x: at.x - 200, y: at.y + 150 }, null]) {
        const { x, y } = from ?? { x: at.x + moved.x, y: at.y + moved.y };
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (let i = 1; i <= 5; i++) {
            await page.mouse.move(x - 12 * i, y - 8 * i);
            const now = await previewAt(page);
            expect(now.x - opened.x, `move ${i}`).toBeCloseTo(moved.x - 12 * i, -0.5);
            expect(now.y - opened.y, `move ${i}`).toBeCloseTo(moved.y - 8 * i, -0.5);
        }
        await page.mouse.up();
        moved = { x: moved.x - 60, y: moved.y - 40 };
        const now = await forceStill(page);
        expect((start.cx - now.cx) * start.k).toBeCloseTo(moved.x, -0.5);
        expect((start.cy - now.cy) * start.k).toBeCloseTo(moved.y, -0.5);
        await expect(preview(page)).toContainText('Number5');
    }

    // Zooming in around a point left of the person moves them, and the preview, to the right
    const before = await previewAt(page);
    await page.mouse.move(at.x + moved.x - 100, at.y + moved.y);
    await page.mouse.wheel(0, -100);
    await expect.poll(async () => (await forceZoom(page))!.k).toBeGreaterThan(start.k * 1.05);
    const { k } = await forceStill(page);
    expect((await previewAt(page)).x - before.x).toBeCloseTo(100 * (k / start.k - 1), -0.7);

    // The legend stays on top of the graph
    const legend = page.getByRole('button', { name: 'Legend' }).filter({ visible: true });
    expect(await legend.evaluate((e) => {
        const b = e.getBoundingClientRect();
        e.style.pointerEvents = 'auto'; // or it can't be hit at all
        const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        e.style.pointerEvents = '';
        return e.contains(top);
    })).toBe(true);

    // The other mouse buttons leave it open
    await page.mouse.click(at.x - 300, at.y + 200, { button: 'right' });
    await page.waitForTimeout(200);
    await expect(preview(page)).toBeVisible();

    // A click closes it, also one on a person, which opens no other preview
    const person = { x: at.x + moved.x + 100 * (k / start.k - 1), y: at.y + moved.y };
    await page.mouse.click(person.x, person.y);
    await expect(preview(page)).toHaveCount(0);
    await page.waitForTimeout(200);
    await expect(preview(page)).toHaveCount(0);
    await page.mouse.click(person.x, person.y);
    await expect(preview(page)).toBeVisible();
    await page.mouse.click(at.x - 300, at.y + 200);
    await expect(preview(page)).toHaveCount(0);

    // One on the legend too, and does nothing else until there is no preview
    const open = await legend.getAttribute('aria-expanded');
    await page.mouse.click(person.x, person.y);
    await expect(preview(page)).toBeVisible();
    const l = (await legend.boundingBox())!;
    await page.mouse.click(l.x + l.width / 2, l.y + l.height / 2);
    await expect(preview(page)).toHaveCount(0);
    await expect(legend).toHaveAttribute('aria-expanded', open!);
    await legend.click();
    await expect(legend).not.toHaveAttribute('aria-expanded', open!);
});

for (const mode of ['force', 'fan', 'pedigree'] as const) {
    for (const size of [PHONE, { width: 1280, height: 800 }]) {
        test(`${mode} at ${size.width}: a click on a preview's text doesn't close it, one beside it does`, async ({ page }) => {
            await fakeApi(page);
            await openGraph(page, size, mode);
            let opened: { x: number; y: number } | undefined;
            if (mode === 'force') {
                await bringToMiddle(page);
                const box = (await chart(page, 'force').boundingBox())!;
                opened = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
            } else await (mode === 'fan' ? chart(page, 'fan').locator('[data-arc-id="1:0"]') : card(page, 1)).click();
            await expect(preview(page)).toBeVisible();
            await still(page);
            await preview(page).locator('p').first().click();
            await preview(page).click({ position: { x: 4, y: 20 } });
            await page.waitForTimeout(200);
            await expect(preview(page)).toBeVisible();
            // Selecting its text, and letting go outside it, also where the person was clicked
            const text = (await preview(page).locator('p').first().boundingBox())!;
            const around = (await chart(page, mode).boundingBox())!;
            for (const end of [{ x: text.x - 30, y: text.y + 5 }, opened ?? { x: around.x + 8, y: text.y }]) {
                await page.mouse.move(text.x + text.width / 2, text.y + text.height / 2);
                await page.mouse.down();
                await page.mouse.move(text.x + 4, text.y + 6, { steps: 3 });
                await page.mouse.move(Math.max(end.x, around.x + 2), end.y, { steps: 3 });
                await page.mouse.up();
                await page.waitForTimeout(200);
                await expect(preview(page)).toBeVisible();
            }
            const box = (await chart(page, mode).boundingBox())!;
            await page.mouse.click(box.x + 8, box.y + box.height / 3);
            await expect(preview(page)).toHaveCount(0);
        });
    }
}

// Chromium's flags: 2 coarse, 4 fine, 6 both
for (const [device, primary] of [['a laptop with a touch screen', 4], ['a tablet with a mouse', 2]] as const) {
    test(`force on ${device}: the mouse gets the hover card, a finger doesn't`, async ({ browser, baseURL }) => {
        const own = await browser.browserType().launch({ args: [`--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=${primary},availablePointerTypes=6`] });
        try {
            const page = await own.newPage({ baseURL, viewport: { width: 1280, height: 800 } });
            await fakeApi(page);
            await openGraph(page, { width: 1280, height: 800 }, 'force');
            await bringToMiddle(page);
            const box = (await chart(page, 'force').boundingBox())!;
            const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
            const hoverCard = page.getByTestId('person-hover-card');
            const cdp = await page.context().newCDPSession(page);
            await page.mouse.move(at.x - 300, at.y + 200);
            for (let i = 0; i < 2; i++) {
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
                for (let t = 0; t < 5; t++) {
                    await page.waitForTimeout(100);
                    await expect(hoverCard, 'while the finger is down').toHaveCount(0);
                }
                await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                await expect(preview(page)).toContainText('Number5');
                await page.mouse.click(at.x - 300, at.y + 200);
                await expect(preview(page)).toHaveCount(0);
                await page.mouse.move(at.x, at.y + 2, { steps: 3 });
                await expect(hoverCard).toBeVisible();
                await page.mouse.move(at.x - 300, at.y + 200, { steps: 3 });
                await expect(hoverCard).toHaveCount(0);
            }
        } finally {
            await own.close();
        }
    });
}

for (const [device, primary] of [['a laptop with a touch screen', 4], ['a tablet with a mouse and a pen', 2]] as const) {
    test(`force on ${device}: fingers and a pen move the graph from a person, a mouse moves the person`, async ({ browser, baseURL }) => {
        const own = await browser.browserType().launch({ args: [`--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=${primary},availablePointerTypes=6`] });
        try {
            const page = await own.newPage({ baseURL, viewport: { width: 1280, height: 800 } });
            // The charts' libraries listen for touches only where the device says it has them
            await page.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 10 }));
            await fakeApi(page);
            await openGraph(page, { width: 1280, height: 800 }, 'force');
            expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(primary === 2);
            const hoverCard = page.getByTestId('person-hover-card');
            const touch = await fingers(page);
            const cdp = await page.context().newCDPSession(page);
            // A pen that sends no touches, as on Windows
            const pen = async (type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', p: Point) => {
                await cdp.send('Input.dispatchMouseEvent', { type, ...p, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen' });
            };
            const penTap = async (p: Point) => { await pen('mousePressed', p); await pen('mouseReleased', p); };
            const middle = async () => {
                const view = await bringToMiddle(page);
                const box = (await chart(page, 'force').boundingBox())!;
                return { view, at: { x: box.x + box.width / 2, y: box.y + box.height / 2 } };
            };
            const byMouse = async (at: Point, dx: number) => {
                await page.mouse.move(at.x, at.y);
                await page.mouse.down();
                await page.mouse.move(at.x + dx, at.y, { steps: 8 });
                await page.mouse.up();
            };

            for (let i = 0; i < 2; i++) {
                const { view, at } = await middle();
                await touch.drag(at, { x: 100, y: 0 });
                expect((view.cx - (await forceStill(page)).cx) * view.k, 'a finger pans').toBeCloseTo(100, -1);
                await touch.drag({ x: at.x + 100, y: at.y }, { x: -100, y: 0 });
                await touch.pinch({ x: at.x + 30, y: at.y }, 60, 120);
                expect((await forceStill(page)).k / view.k, 'two fingers pinch').toBeCloseTo(2, 1);
                await expect(preview(page)).toHaveCount(0);

                // The pen, first right after the pinch
                const again = await middle();
                await touch.pinch({ x: again.at.x, y: again.at.y + 200 }, 100, 100);
                await penTap(again.at);
                await expect(preview(page)).toContainText('Number5');
                await touch.pinch({ x: again.at.x, y: again.at.y + 200 }, 100, 100);
                await expect(preview(page)).toBeVisible();
                await penTap({ x: again.at.x - 300, y: again.at.y + 200 });
                await expect(preview(page)).toHaveCount(0);
                const before = await forceStill(page);
                await pen('mousePressed', again.at);
                for (let n = 1; n <= 8; n++) await pen('mouseMoved', { x: again.at.x + n * 10, y: again.at.y });
                await pen('mouseReleased', { x: again.at.x + 80, y: again.at.y });
                expect((before.cx - (await forceStill(page)).cx) * before.k, 'a pen pans').toBeCloseTo(80, -1);
                await expect(hoverCard).toHaveCount(0);
                await expect(preview(page)).toHaveCount(0);

                // The mouse moves the person, who springs back, and not the graph
                const last = await middle();
                await byMouse(last.at, 100);
                expect((last.view.cx - (await forceStill(page)).cx) * last.view.k, 'a mouse on a person').toBeCloseTo(0, -1);
            }
        } finally {
            await own.close();
        }
    });
}

test('Find person opens its list again after a pick or Escape: by typing, a click or an arrow key', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'force');
    const find = page.getByPlaceholder('Find person…');
    const results = page.getByTestId('find-person-results');
    await find.click();
    await page.keyboard.type('Number5');
    // A pick empties the field, so there is something to list once a name is typed
    const pick = () => results.getByRole('button').first().click();
    const escape = () => page.keyboard.press('Escape');
    const type = () => page.keyboard.type('Number6');
    for (const [close, open] of [[pick, type], [escape, () => page.keyboard.press('Backspace')], [escape, () => find.click()], [escape, () => page.keyboard.press('ArrowDown')]]) {
        await expect(results).toBeVisible();
        await close();
        await expect(results).toHaveCount(0);
        await expect(find).toBeFocused();
        await open();
        await expect(results).toBeVisible();
        await find.fill('Number5');
    }
    // Enter picks from a list opened again
    await page.keyboard.press('Escape');
    await find.fill('Number6');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(results).toHaveCount(0);
    await expect(find).toHaveValue('');
});

test.describe('Legend by touch', () => {
    test.use({ hasTouch: true, isMobile: true });
    for (const size of [{ width: 820, height: 1180 }, { width: 844, height: 390 }]) {
        for (const mode of ['force', 'fan'] as const) {
            test(`${mode} at ${size.width}: a tap on the legend with a preview open only closes the preview`, async ({ page }) => {
                await fakeApi(page);
                await openGraph(page, size, mode);
                const legend = page.getByRole('button', { name: mode === 'force' ? 'Legend' : 'Lineage' }).filter({ visible: true });
                const open = await legend.getAttribute('aria-expanded');
                const cdp = await page.context().newCDPSession(page);
                for (const ms of [0, 80]) {
                    if (mode === 'force') {
                        await bringToMiddle(page);
                        const box = (await chart(page, 'force').boundingBox())!;
                        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
                    } else await chart(page, 'fan').locator('[data-arc-id="1:0"]').tap();
                    await expect(preview(page)).toBeVisible();
                    const b = (await legend.boundingBox())!;
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: b.x + b.width / 2, y: b.y + b.height / 2 }] });
                    await page.waitForTimeout(ms);
                    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
                    await expect(preview(page)).toHaveCount(0);
                    await page.waitForTimeout(300);
                    await expect(legend, `${ms} ms`).toHaveAttribute('aria-expanded', open!);
                }
                await legend.tap();
                await expect(legend).not.toHaveAttribute('aria-expanded', open!);
            });
        }
    }
});

test('the focal person picker opens again right after a pick: by a click, an arrow key or typing', async ({ page }) => {
    await fakeApi(page);
    for (const path of ['/', '/map']) {
        await openGraph(page, { width: 1280, height: 800 }, 'fan');
        await page.goto(path);
        /** The rows of the open list. */
        const list = picker(page).locator('xpath=../..').getByRole('button', { name: /b\.\s\d{4}/ });
        await picker(page).click();
        await list.filter({ hasText: 'Number3' }).click();
        await expect(list).toHaveCount(0);
        await expect(picker(page)).toHaveValue('Person Number3');

        await picker(page).click();
        await list.filter({ hasText: 'Number4' }).click();
        await expect(list).toHaveCount(0);
        await page.mouse.move(700, 500); // off the list, where it would choose a row
        await page.keyboard.press('ArrowDown');
        await expect(list).toHaveCount(8);
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Enter');
        await expect(picker(page)).toHaveValue('Person Number1');
        await expect(list).toHaveCount(0);
        // Typing replaces the name
        await page.keyboard.type('Number6');
        await expect(list).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(list).toHaveCount(0);
        await expect(picker(page)).toHaveValue('Person Number1');
        await picker(page).click();
        await expect(list).toHaveCount(8);
        await page.mouse.click(700, 500);
        await expect(list).toHaveCount(0);
    }
});

test('dragging by a person moves the chart and opens nothing', async ({ page }) => {
    await fakeApi(page);
    await openGraph(page, { width: 1280, height: 800 }, 'pedigree');
    const from = await centreOf(card(page, 1));
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 90, from.y + 60, { steps: 5 });
    await page.mouse.up();
    const to = await centreOf(card(page, 1));
    expect(to.x - from.x).toBeCloseTo(90, 0);
    await expect(preview(page)).toHaveCount(0);
    await card(page, 1).click();
    await expect(preview(page)).toBeVisible();
});

test.describe('Pedigree expand buttons', () => {
    // Every parent and grandparent of person 1 has a brother or sister, so each card has a siblings button
    const siblings = [2, 3, 4, 5, 6, 7].map(n => ({ ...NODES[n - 1], id: `N_sibling-${n}`, label: `Sibling Of${n}` }));
    // Names about as wide as fit on a card, on one line and on two
    const WIDE: Record<string, string> = { [id(3)]: 'Emma Hammersmith', [id(4)]: 'Gwen Wommack-Hamm', [id(5)]: 'Christopherson Montgomerywood' };
    const nodes = [...NODES.map(n => ({ ...n, label: WIDE[n.id] ?? n.label, deathYear: 1999 })), ...siblings];
    const edges = [...EDGES, ...[2, 3, 4, 5, 6, 7].map(n => ({ source: `N_sibling-${n}`, target: id(2 * n), type: 'parent_child' }))];

    for (const size of [PHONE, { width: 1280, height: 800 }]) {
        for (const layout of ['Vertical', 'Horizontal']) {
            test(`${layout} at ${size.width}: no card covers them, and they work`, async ({ page }) => {
                await fakeApi(page, { nodes, edges });
                await openGraph(page, size, 'pedigree');
                await page.getByTitle(`${layout} layout`).click();
                await expect(card(page, 7)).toBeVisible();
                // Zoomed out until the parents are on screen on a phone too
                await page.mouse.move(size.width / 2, size.height / 2);
                await expect(async () => {
                    await page.mouse.wheel(0, 100);
                    await expect(card(page, 2)).toBeInViewport({ ratio: 1, timeout: 200 });
                    await expect(card(page, 3)).toBeInViewport({ ratio: 1, timeout: 200 });
                }).toPass({ timeout: 10_000, intervals: [50] });
                await view(page, 'pedigree');
                const buttons = chart(page, 'pedigree').locator('[data-testid^="expand-"]');
                expect(await buttons.count()).toBeGreaterThanOrEqual(6);
                // Wherever a button is on screen, it is what a tap there reaches: its middle and its edges
                const covered = () => buttons.evaluateAll((els) => {
                    const svg = els[0].closest('svg')!.getBoundingClientRect();
                    return els.flatMap((el) => {
                        const r = el.querySelector('[data-button-face]')!.getBoundingClientRect();
                        const [cx, cy, d] = [r.x + r.width / 2, r.y + r.height / 2, r.width / 2 - 1.5];
                        return [[0, 0], [-d, 0], [d, 0], [0, -d], [0, d]]
                            .map(([dx, dy]) => ({ x: cx + dx, y: cy + dy }))
                            .filter(p => p.x > svg.left && p.x < svg.right && p.y > svg.top + 60 && p.y < svg.bottom)
                            .filter(p => !el.contains(document.elementFromPoint(p.x, p.y)))
                            .map(() => `${el.getAttribute('data-testid')} of ${el.getAttribute('data-expands')}`);
                    });
                });
                await expect.poll(covered).toEqual([]);

                // Nor do they cover a card's text
                expect(await chart(page, 'pedigree').evaluate((svg) => {
                    const faces = [...svg.querySelectorAll('[data-button-face]')].map(e => e.getBoundingClientRect());
                    return [...svg.querySelectorAll('[data-person-id] text')].filter((text) => {
                        const t = text.getBoundingClientRect();
                        return faces.some(f => f.left < t.right && f.right > t.left && f.top < t.bottom && f.bottom > t.top);
                    }).map(text => text.textContent);
                })).toEqual([]);

                const sibling = chart(page, 'pedigree').locator('[data-person-id="N_sibling-2"]');
                await expect(sibling).toHaveCount(0);
                await chart(page, 'pedigree').locator(`[data-testid="expand-siblings"][data-expands="${id(2)}"]`).click();
                await expect(sibling).toHaveCount(1);
                await expect(preview(page)).toHaveCount(0);
                await chart(page, 'pedigree').locator(`[data-testid="collapse-siblings"][data-expands="${id(2)}"]`).click();
                await expect(sibling).toHaveCount(0);
            });
        }
    }
});

test.describe('Turning the phone', () => {
    test('pedigree: the person in the middle stays there, and turning back restores the view', async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, PHONE, 'pedigree');
        await expect(card(page, 5)).toHaveCount(1);
        const middle = async () => { const b = (await chart(page, 'pedigree').boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
        // Bring a grandparent to the middle
        const from = await centreOf(card(page, 5));
        const target = await middle();
        await page.mouse.move(target.x, target.y);
        for (let i = 0; i < 4; i++) {
            const at = await centreOf(card(page, 5));
            const by = { x: Math.max(-150, Math.min(150, target.x - at.x)), y: Math.max(-150, Math.min(150, target.y - at.y)) };
            await page.mouse.move(target.x - by.x / 2, target.y - by.y / 2);
            await page.mouse.down();
            await page.mouse.move(target.x + by.x / 2, target.y + by.y / 2, { steps: 4 });
            await page.mouse.up();
        }
        expect(Math.abs((await centreOf(card(page, 5))).x - target.x), `moved from ${from.x}`).toBeLessThan(10);
        const before = await view(page, 'pedigree');
        await page.setViewportSize(PHONE_TURNED);
        await expect(card(page, 8)).toHaveCount(1);
        await view(page, 'pedigree');
        const turned = await centreOf(card(page, 5));
        const now = await middle();
        expect(Math.abs(turned.x - now.x)).toBeLessThan(15);
        expect(Math.abs(turned.y - now.y)).toBeLessThan(15);
        await page.setViewportSize(PHONE);
        await expect(card(page, 8)).toHaveCount(0);
        const back = await view(page, 'pedigree');
        for (const key of ['k', 'x', 'y'] as const) expect(back[key], key).toBeCloseTo(before[key], 1);
    });

    test('a chart that was not moved is shown from its start position at every size', async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, PHONE, 'pedigree');
        const middle = async (mode: 'fan' | 'pedigree') => { const b = (await chart(page, mode).boundingBox())!; return { width: b.width, height: b.height }; };
        const offset = async () => { const v = await view(page, 'pedigree'); const b = await middle('pedigree'); return { x: v.x - b.width / 2, y: v.y - b.height / 2 }; };
        /** How the fan is shown, and how Reset view shows it. */
        const fan = async () => {
            await modeButton(page, 'fan').click();
            const shown = await view(page, 'fan');
            await page.getByTitle('Reset view').click();
            const reset = await view(page, 'fan');
            await modeButton(page, 'pedigree').click();
            return { shown, reset };
        };
        await expect(card(page, 1)).toBeVisible();
        expect(await offset()).toEqual({ x: 0, y: 0 });
        // Turned before the fan chart was ever looked at, and again afterwards
        for (const size of [PHONE_TURNED, PHONE, { width: 1280, height: 300 }]) {
            await page.setViewportSize(size);
            await expect(card(page, 8)).toHaveCount(size === PHONE ? 0 : 1);
            expect(await offset(), `${size.width}`).toEqual({ x: 0, y: 0 });
            const { shown, reset } = await fan();
            expect(shown, `${size.width}`).toEqual(reset);
        }
        // And when the page was left in between
        await page.waitForTimeout(600); // saved
        await gotoMap(page);
        await page.setViewportSize(PHONE);
        await page.goto('/');
        const { shown, reset } = await fan();
        expect(shown).toEqual(reset);
    });

    test('pedigree: the layout switched between turns starts from its own view', async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, PHONE, 'pedigree');
        await expect(card(page, 1)).toBeVisible();
        await page.mouse.move(300, 650);
        await page.mouse.down();
        await page.mouse.move(60, 650, { steps: 5 });
        await page.mouse.up();
        const portrait = await view(page, 'pedigree');
        await page.setViewportSize(PHONE_TURNED);
        await expect(card(page, 8)).toHaveCount(1);
        await page.getByTitle('Vertical layout').click();
        const nearest = () => chart(page, 'pedigree').evaluate((svg) => {
            const box = svg.getBoundingClientRect();
            return [...svg.querySelectorAll('[data-person-id]')].map((e) => {
                const b = e.querySelector('rect')!.getBoundingClientRect();
                return { id: e.getAttribute('data-person-id'), d: Math.hypot(b.x + b.width / 2 - box.x - box.width / 2, b.y + b.height / 2 - box.y - box.height / 2) };
            }).sort((a, b) => a.d - b.d)[0];
        });
        await view(page, 'pedigree');
        const turned = await nearest();
        await page.setViewportSize(PHONE);
        await expect(card(page, 8)).toHaveCount(0);
        const back = await view(page, 'pedigree');
        // Not the other layout's position
        expect(Math.abs(back.x - portrait.x) + Math.abs(back.y - portrait.y)).toBeGreaterThan(5);
        const now = await nearest();
        expect(now.d).toBeLessThan(turned.d + 60);
    });

    test('mode, focal person, zoom and the open preview are kept', async ({ page }) => {
        const errors: string[] = [];
        page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
        page.on('pageerror', e => errors.push(e.message));
        await fakeApi(page);
        await openGraph(page, PHONE, 'fan', id(2));
        await expect(chart(page, 'fan')).toBeVisible();
        await page.mouse.move(200, 400);
        for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -100);
        const before = await view(page, 'fan');
        await chart(page, 'fan').locator('[data-arc-id="1:0"]').click();
        await expect(page.getByTestId('person-preview-sheet')).toBeVisible();
        for (const size of [PHONE_TURNED, { width: 767, height: 800 }, { width: 768, height: 800 }, { width: 1279, height: 800 }, { width: 1280, height: 800 }, PHONE]) {
            await page.setViewportSize(size);
            await expect(modeButton(page, 'fan')).toHaveClass(/bg-primary/);
            await expect(picker(page)).toHaveValue(LONG_NAME);
            await expect(preview(page)).toBeVisible();
            await expect(preview(page)).toBeInViewport({ ratio: 1 });
            expect((await view(page, 'fan')).k).toBe(before.k);
        }
        const after = await view(page, 'fan');
        expect(after.x).toBeCloseTo(before.x, 0);
        expect(after.y).toBeCloseTo(before.y, 0);
        expect(errors).toEqual([]);
    });

    test('force: the zoom and what is in the middle are kept', async ({ page }) => {
        await fakeApi(page);
        await openGraph(page, PHONE, 'force');
        await expect(chart(page, 'force')).toBeVisible();
        await page.getByTitle('Reset view').click();
        await forceStill(page);
        const before = await forceStill(page);
        for (const size of [PHONE_TURNED, PHONE]) {
            await page.setViewportSize(size);
            const now = await forceStill(page);
            expect(now.k).toBeCloseTo(before.k, 5);
            expect(now.cx).toBeCloseTo(before.cx, 0);
            expect(now.cy).toBeCloseTo(before.cy, 0);
        }
    });
});

test.describe('Map drawer and time slider', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });
    const drawer = (page: Page) => page.getByRole('complementary').filter({ hasText: 'Springfield' });
    const slider = (page: Page) => page.getByRole('slider', { name: 'Window start year' });

    test('both stay clear of the safe area, and the drawer is 40% of the screen', async ({ page }) => {
        await fakeApi(page);
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34, left: 0, right: 0 } });
        await gotoMap(page);
        await expect(slider(page)).toBeVisible();
        const usable = PHONE.height - 34;
        const time = (await page.getByTestId('time-slider').boundingBox())!;
        expect(time.y + time.height).toBeLessThanOrEqual(usable);
        // Not twice the inset
        expect(time.y + time.height).toBeGreaterThan(usable - 24);
        await gotoMap(page, '?event=event-3');
        const box = (await drawer(page).boundingBox())!;
        expect(box.y + box.height).toBeCloseTo(usable, 0);
        expect(box.height).toBeCloseTo(PHONE.height * 0.4, 0);
        expect(await drawer(page).evaluate(e => e.className)).toContain('40dvh');
    });

    test('the slider holds its controls, and an empty map\'s message is clear of it', async ({ page }) => {
        await fakeApi(page, { events: [] });
        await gotoMap(page);
        const message = page.getByText('No events with coordinates yet').locator('..');
        const time = page.getByTestId('time-slider');
        await expect(message).toBeVisible();
        for (const size of [{ width: 320, height: 640 }, PHONE, PHONE_TURNED]) {
            await page.setViewportSize(size);
            // Measured together, once the page has taken the new size
            await expect.poll(async () => time.evaluate((slider, { width, message }) => {
                const card = slider.getBoundingClientRect();
                const outside = [...slider.querySelectorAll('button, select, label')]
                    .filter((e) => { const b = e.getBoundingClientRect(); return b.left < card.left || b.right > card.right; })
                    .map(e => e.getAttribute('aria-label') ?? e.textContent);
                return { sized: innerWidth === width, outside, covered: message!.getBoundingClientRect().bottom > card.top };
            }, { width: size.width, message: await message.elementHandle() }), `${size.width}`).toEqual({ sized: true, outside: [], covered: false });
        }
        await expect(page.getByRole('checkbox', { name: 'Show undated' })).toBeVisible();
    });

    test('the open drawer, the window and the scope are kept through a turn', async ({ page }) => {
        await fakeApi(page);
        await gotoMap(page, '?t=1880&t_end=1910&event=event-3');
        await expect(drawer(page)).toContainText(label(4));
        for (const size of [PHONE_TURNED, PHONE]) {
            await page.setViewportSize(size);
            await expect(drawer(page)).toContainText(label(4));
            await expect(drawer(page)).toBeInViewport({ ratio: 0.99 });
            await expect(slider(page)).toHaveAttribute('aria-valuenow', '1880');
            await expect(page.getByRole('slider', { name: 'Window end year' })).toHaveAttribute('aria-valuenow', '1910');
        }
    });

    for (const size of [PHONE, { width: 820, height: 1180 }, { width: 1440, height: 900 }]) {
        test(`the map's events are under the open drawer, not on it (${size.width})`, async ({ page }) => {
            // Events all over the map, so that some are where the drawer is, in the years shown first
            await fakeApi(page);
            const events = Array.from({ length: 400 }, (_, i) => ({ id: `event-${i}`, person_id: id(1), person_name: 'Someone', type: 'birth', lat: 40 + (i % 20), lng: -20 + Math.floor(i / 20) * 2, sort_date: '1860-01-01', sort_end_date: null, has_assets: false, place_name: 'Springfield' }));
            await page.route(url => url.pathname === '/api/map/events', route => route.fulfill({ json: { events, extent: { minDate: '1850-01-01', maxDate: '1980-01-01', bbox: [-20, 40, 18, 59] } } }));
            await page.setViewportSize(size);
            await gotoMap(page, '?event=event-3');
            await expect(drawer(page)).toBeVisible();
            await still(page);
            // Hiding the events changes the page: they are drawn
            const shown = (on: boolean) => page.evaluate(v => { document.querySelector<HTMLElement>('.maplibregl-control-container')!.style.visibility = v; }, on ? '' : 'hidden');
            await expect.poll(async () => {
                await shown(false);
                const without = await page.screenshot();
                await shown(true);
                return without.equals(await page.screenshot());
            }).toBe(false);
            const withMap = await drawer(page).screenshot();
            await page.addStyleTag({ content: '.maplibregl-map { visibility: hidden !important } .maplibregl-map * { visibility: hidden !important }' });
            expect(withMap.equals(await drawer(page).screenshot())).toBe(true);
        });
    }

    test('swiping the handle down closes the drawer', async ({ page }) => {
        await fakeApi(page);
        await gotoMap(page, '?event=event-3');
        const handle = page.getByRole('button', { name: 'Drag to dismiss' });
        const touch = await fingers(page);
        await touch.drag(await centreOf(handle), { x: 0, y: 40 });
        await expect(drawer(page)).toBeVisible();
        await touch.drag(await centreOf(handle), { x: 0, y: 140 });
        await expect(drawer(page)).toHaveCount(0);
    });
});
