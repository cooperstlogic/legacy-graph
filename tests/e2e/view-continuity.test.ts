import { test, expect, type Page } from '@playwright/test';
import { AUTH_BASE } from './authSession';
import { DESKTOP, PEOPLE, PERSON_ID, PHONE, button, fakePages, gotoMap, gotoPerson, person, topBar } from './fakePages';

// Moving between the charts, the map and the pages of people without losing one's place
// (SPECIFICATION.md §6.2.2 Back link, §6.5 View on graph/map, §6.7 and §6.11), with faked API
// responses, and tapping people in the force graph the way real fingers and browsers do.

const NAME = 'Ottilie Dialogue';
const OTHER = 'N_dlg-row-5';
const back = (page: Page, to: string) => topBar(page).getByRole('link', { name: `Back to ${to}`, exact: true });
const title = (page: Page, name: string) => expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
const preview = (page: Page) => page.getByTestId('person-preview-sheet').or(page.getByTestId('person-preview-popover'));
const focal = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('legacy-graph-focal-v1') ?? '{}').state?.focalPersonId as string | null);
interface Saved { zoom: { k: number; cx: number; cy: number } | null; positions: Record<string, { x: number; y: number }> }
const saved = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('dashboard-state-v1') ?? '{}') as Saved);

/** The force graph, laid out and still. */
async function settled(page: Page) {
    let last = '';
    await expect.poll(async () => {
        const was = last;
        const { zoom, positions } = await saved(page);
        last = zoom ? JSON.stringify({ zoom, positions }) : '';
        return !!last && last === was;
    }, { timeout: 20_000, intervals: [600] }).toBe(true);
    return (await saved(page)).zoom!;
}

/** The force graph comes to rest with this person in the middle. */
async function expectInMiddle(page: Page, id: string) {
    await expect(async () => {
        const zoom = await settled(page);
        const at = (await saved(page)).positions[id];
        expect(Math.abs(zoom.cx - at.x)).toBeLessThan(2);
        expect(Math.abs(zoom.cy - at.y)).toBeLessThan(2);
    }).toPass({ timeout: 15_000 });
    // On screen too, not only in what was saved
    const box = (await page.locator('canvas').first().boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.click(middle.x, middle.y);
    await expect(preview(page)).toContainText(id === PERSON_ID ? NAME : 'Number5');
    await page.mouse.click(middle.x - 60, middle.y + 90);
    await expect(preview(page)).toHaveCount(0);
}

async function openGraph(page: Page, focalId: string | null = PERSON_ID, vizMode = 'force') {
    await page.addInitScript(({ focalId, vizMode }) => {
        if (localStorage.getItem('dashboard-state-v1')) return;
        localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode }));
        localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: focalId }, version: 1 }));
    }, { focalId, vizMode });
    await page.goto('/');
    await expect(page.locator('canvas').first()).toBeVisible();
}

/** Brings person 5 to the middle of the force graph; returns where on the screen that is. */
async function findPerson(page: Page) {
    await expect(async () => {
        await page.getByPlaceholder('Find person…').fill('Number5');
        await page.getByTestId('find-person-results').getByRole('button').first().click();
        await page.getByPlaceholder('Find person…').blur();
        const { cy, k } = await settled(page);
        expect(k).toBeCloseTo(2.8, 2);
        // Still where they were when the camera set off: the layout has come to rest, and won't move them later
        expect(Math.abs(cy - (await saved(page)).positions[OTHER].y)).toBeLessThan(0.001);
    }).toPass({ timeout: 40_000 });
    const b = (await page.locator('canvas').first().boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function finger(page: Page) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) =>
        cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((p, id) => ({ ...p, id })) });
    return async (at: { x: number; y: number }, ...moves: [number, number][]) => {
        await send('touchStart', [at]);
        for (const [x, y] of moves) await send('touchMove', [{ x: at.x + x, y: at.y + y }]);
        await send('touchEnd', []);
    };
}

test.describe('Tapping a person in the force graph', () => {
    test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

    test('works for a finger that trembles, or lands beside the dot', async ({ page }) => {
        await fakePages(page);
        await openGraph(page);
        const at = await findPerson(page);
        const touch = await finger(page);
        for (const [offset, moves] of [
            [[0, 0], [[1, 2], [2, 3], [1, 2]]],
            [[0, 0], [[3, 5]]],
            [[20, 0], []],
        ] as [[number, number], [number, number][]][]) {
            await findPerson(page);
            await touch({ x: at.x + offset[0], y: at.y + offset[1] }, ...moves);
            await expect(preview(page)).toContainText('Number5');
            await touch({ x: at.x - 150, y: at.y - 200 });
            await expect(preview(page)).toHaveCount(0);
        }
        // There and back is a drag, not a tap; so is a long one
        await findPerson(page);
        await touch(at, [0, 40], [0, 0]);
        await touch(at, [0, 40]);
        await page.waitForTimeout(300);
        await expect(preview(page)).toHaveCount(0);
    });

    test('works where the browser alters what is read from a canvas (Brave)', async ({ page }) => {
        await page.addInitScript(() => {
            const read = CanvasRenderingContext2D.prototype.getImageData;
            CanvasRenderingContext2D.prototype.getImageData = function (...args: Parameters<typeof read>) {
                const image = read.apply(this, args);
                for (let i = 0; i < image.data.length; i++) if (i % 4 !== 3) image.data[i] ^= 1;
                return image;
            };
        });
        await fakePages(page);
        await openGraph(page);
        const at = await findPerson(page);
        await (await finger(page))(at);
        await expect(preview(page)).toContainText('Number5');
    });
});

test('a mouse gets the hover card and the preview where a canvas can\'t be read exactly', async ({ page }) => {
    await page.addInitScript(() => {
        const read = CanvasRenderingContext2D.prototype.getImageData;
        CanvasRenderingContext2D.prototype.getImageData = function (...args: Parameters<typeof read>) {
            const image = read.apply(this, args);
            for (let i = 0; i < image.data.length; i++) if (i % 4 !== 3) image.data[i] ^= 1;
            return image;
        };
    });
    await fakePages(page);
    await openGraph(page);
    const at = await findPerson(page);
    await page.mouse.move(at.x - 100, at.y - 100);
    await page.mouse.move(at.x, at.y);
    await expect(page.getByTestId('person-hover-card')).toBeVisible();
    await page.mouse.move(at.x - 100, at.y - 100);
    await expect(page.getByTestId('person-hover-card')).toHaveCount(0);
    await page.mouse.click(at.x, at.y);
    await expect(preview(page)).toContainText('Number5');
});

test.describe('Back link', () => {
    test('from the graph: back to the graph as it was, through a relative', async ({ page }) => {
        await fakePages(page);
        await openGraph(page);
        const at = await findPerson(page);
        const before = await settled(page);
        await page.mouse.click(at.x, at.y);
        await preview(page).getByRole('button', { name: 'Profile' }).click();
        await title(page, 'Relative Number5');
        await expect(back(page, 'Graph')).toBeVisible();
        // The page of a person doesn't change who the focal person is
        expect(await focal(page)).toBe(PERSON_ID);
        // A reload (phones drop pages in the background) keeps the way back
        await page.reload();
        await back(page, 'Graph').click();
        await title(page, 'Graph');
        const after = await settled(page);
        expect(after.k).toBeCloseTo(before.k, 3);
        expect(after.cx).toBeCloseTo(before.cx, 0);
        expect(after.cy).toBeCloseTo(before.cy, 0);
    });

    test('from the map: back to the map as it was, its open event included', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await gotoMap(page, '?event=event-0&t=1850&t_end=1900');
        const link = page.getByRole('link', { name: NAME });
        await expect(link).toBeVisible();
        await page.waitForTimeout(800); // the camera's flight to the events
        type Camera = { jumpTo(o: object): void; getZoom(): number; getCenter(): { lng: number; lat: number } };
        const camera = () => page.evaluate(() => { const m = (window as unknown as { __map: Camera }).__map; return { zoom: m.getZoom(), ...m.getCenter() }; });
        await page.evaluate(() => (window as unknown as { __map: Camera }).__map.jumpTo({ center: [10, 50], zoom: 4 }));
        await link.click();
        await title(page, NAME);
        await back(page, 'Map').click();
        await title(page, 'Map');
        await expect(link).toBeVisible();
        await expect(page).toHaveURL(/t=1850/);
        await page.waitForTimeout(800);
        const now = await camera();
        expect(now.zoom).toBeCloseTo(4, 1);
        expect(now.lng).toBeCloseTo(10, 0);
        expect(now.lat).toBeCloseTo(50, 0);
        // Another scope is shown whole, as ever
        await page.getByPlaceholder('Focal person…').click();
        await page.getByRole('button', { name: /Person Number3/ }).click();
        await page.getByRole('button', { name: 'Focal person', exact: true }).click();
        await expect.poll(async () => (await camera()).lat).toBeGreaterThan(60);
    });

    test('from another person: back to them, then to where that was opened', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await page.goto(`/people/${PERSON_ID}`);
        // Opened by its address: there is nowhere in the app to go back to
        await back(page, 'People').click();
        await expect(page).toHaveURL(/\/people$/);
        await page.getByText('Listed Person0').first().click();
        await title(page, 'Relative Number0');
        await expect(back(page, 'People')).toBeVisible();
        // As if by a link on the page
        await button(topBar(page), 'Search').click();
        await page.getByRole('combobox').fill('Found');
        await page.getByRole('option', { name: /Found Person0/ }).first().click();
        await expect(page).toHaveURL(/found-0/);
        await back(page, 'Relative Number0').click();
        await title(page, 'Relative Number0');
        await back(page, 'People').click();
        await title(page, 'People');
    });

    test('a story opened from a person goes back to that person', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await gotoPerson(page);
        await button(topBar(page), 'Write a story').click();
        await expect(page).toHaveURL(/stories\/new/);
        // Something to lose, so that leaving asks, however fast the editor loads
        await page.getByPlaceholder('Story title…').fill('The mill');
        await back(page, NAME).click();
        await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard', exact: true }).click();
        await title(page, NAME);
        await expect(back(page, 'People')).toBeVisible();
    });

    test('leaving a story opened from a person asks nothing when nothing was typed', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await gotoPerson(page);
        await button(topBar(page), 'Write a story').click();
        await title(page, 'New Story');
        await expect(page.locator('[contenteditable="true"] [data-mention-id]')).toBeVisible();
        await page.waitForTimeout(500); // the editor reports changes after a delay
        await back(page, NAME).click();
        await title(page, NAME);
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });
});

/** A person with one event on the map. */
async function withPlace(page: Page) {
    await page.route(url => url.pathname === `/api/people/${PERSON_ID}`, route => route.fulfill({
        json: person(PERSON_ID, 'Ottilie', 'Dialogue', { events: [
            { id: 'e1', type: 'birth', date: '1921', sort_date: '1921-01-01', location: { name: 'Millbrook', lat: 64.15, lng: -21.94 } },
            { id: 'e2', type: 'residence', date: '1950', sort_date: '1950-01-01', sort_end_date: '1963-01-01', location: { name: 'Millbrook', lat: 64.2, lng: -21.9 } },
            { id: 'e3', type: 'death', date: '1999', sort_date: '1999-01-01', location: { name: 'Elsewhere' } },
        ] }),
    }));
}

test.describe('View on graph and on map', () => {
    for (const role of ['admin', 'guest'] as const) {
        test(`${role}: View on graph makes them the focal person, in the middle, and Undo brings the last one back`, async ({ page }) => {
            await fakePages(page, role);
            await page.setViewportSize(DESKTOP);
            await openGraph(page, OTHER);
            await findPerson(page);
            await page.goto(`/people/${PERSON_ID}`);
            await button(topBar(page), 'View on graph').click();
            await title(page, 'Graph');
            await expect(page.getByPlaceholder('Focal person…')).toHaveValue(NAME);
            await expectInMiddle(page, PERSON_ID);
            await page.getByRole('button', { name: 'Undo' }).click();
            await expect(page.getByPlaceholder('Focal person…')).toHaveValue('Person Number5');
            expect(await focal(page)).toBe(OTHER);
            await page.goBack();
            await title(page, NAME);
        });
    }

    test('View on graph for who already is the focal person brings them back to the middle', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await openGraph(page, PERSON_ID);
        await findPerson(page);
        await page.goto(`/people/${PERSON_ID}`);
        await button(topBar(page), 'View on graph').click();
        await title(page, 'Graph');
        await expect(page.getByRole('button', { name: 'Undo' })).toHaveCount(0);
        await expectInMiddle(page, PERSON_ID);
    });

    test('phone: in the "⋯" menu; View on map shows their events, all years of them', async ({ page }) => {
        await fakePages(page);
        await withPlace(page);
        await page.setViewportSize(PHONE);
        await gotoPerson(page);
        await button(topBar(page), 'More actions').click();
        await expect(page.getByRole('menuitem')).toHaveText(['View on graph', 'View on map', 'Write a story']);
        await page.getByRole('menuitem', { name: 'View on map' }).click();
        await title(page, 'Map');
        await expect(page.getByPlaceholder('Focal person…')).toHaveValue(NAME);
        await expect(page).toHaveURL(/scope=focal/);
        await expect(page).toHaveURL(new RegExp(`person=${PERSON_ID}`));
        await expect(page).toHaveURL(/t=1921&t_end=1963/);
        await page.goBack();
        await title(page, NAME);
    });

    test('a tablet has them in the "⋯" menu, a desktop beside Add Event', async ({ page }) => {
        await fakePages(page);
        await withPlace(page);
        await page.setViewportSize({ width: 1280, height: 800 });
        await gotoPerson(page);
        for (const name of ['View on graph', 'View on map', 'Write a story', 'Add Event']) await expect(button(topBar(page), name)).toBeInViewport({ ratio: 1 });
        await page.setViewportSize({ width: 768, height: 1024 });
        await expect(button(topBar(page), 'Add Event')).toBeInViewport({ ratio: 1 });
        await expect(button(topBar(page), 'View on graph')).toHaveCount(0);
        await button(topBar(page), 'More actions').click();
        await expect(page.getByRole('menuitem')).toHaveText(['View on graph', 'View on map', 'Write a story']);
    });

    test('without a place on the map there is no View on map', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await gotoPerson(page);
        await expect(button(topBar(page), 'View on graph')).toBeVisible();
        await expect(button(topBar(page), 'View on map')).toHaveCount(0);
    });
});

type Camera = { jumpTo(o: object): void; getZoom(): number; getCenter(): { lng: number; lat: number } };
const camera = (page: Page) => page.evaluate(() => { const m = (window as unknown as { __map: Camera }).__map; return { zoom: m.getZoom(), ...m.getCenter() }; });
interface Node { id: string; birthYear: number | null }

test.describe('What changed meanwhile', () => {
    /** The graph the page gets, with these people's birth years changed. */
    const withYears = async (page: Page, years: Record<string, number>) => {
        await page.route(url => url.pathname === '/api/graph', async (route) => {
            const json = { nodes: GRAPH.nodes.map(n => ({ ...n, birthYear: years[n.id] ?? n.birthYear })), edges: GRAPH.edges };
            await route.fulfill({ json });
        });
    };
    const GRAPH = {
        nodes: Array.from({ length: 15 }, (_, i) => ({
            id: i ? `N_dlg-row-${i}` : PERSON_ID, label: i ? `Person Number${i}` : NAME, sex: 'F',
            birthYear: 1950 - 30 * Math.floor(Math.log2(i + 1)), deathYear: null, birthPlace: null, deathPlace: null, primaryAsset: null,
        })) as (Node & Record<string, unknown>)[],
        edges: Array.from({ length: 14 }, (_, i) => ({ source: i < 2 ? PERSON_ID : `N_dlg-row-${Math.floor(i / 2)}`, target: `N_dlg-row-${i + 1}`, type: 'parent_child' })),
    };
    for (const reload of [true, false]) {
        test(`a corrected birth year: View on graph still has the person in the middle (${reload ? 'loaded anew' : 'in the open app'})`, async ({ page }) => {
            await fakePages(page);
            await withYears(page, {});
            await page.setViewportSize(DESKTOP);
            await openGraph(page, OTHER);
            const at = await findPerson(page);
            await page.mouse.click(at.x, at.y);
            await preview(page).getByRole('button', { name: 'Profile' }).click();
            await title(page, 'Relative Number5');
            await withYears(page, { [PERSON_ID]: 1990 });
            if (reload) await page.reload();
            // Later on, when the people it has are out of date
            else await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 3_600_000; });
            await button(topBar(page), 'View on graph').click();
            await title(page, 'Graph');
            await expectInMiddle(page, OTHER);
        });
    }

    test('a corrected birth year: Back shows the same people', async ({ page }) => {
        await fakePages(page);
        await withYears(page, {});
        await page.setViewportSize(DESKTOP);
        await openGraph(page);
        const at = await findPerson(page);
        await page.mouse.click(at.x, at.y);
        await preview(page).getByRole('button', { name: 'Profile' }).click();
        await title(page, 'Relative Number5');
        await withYears(page, { [PERSON_ID]: 1990 });
        await page.reload();
        await back(page, 'Graph').click();
        await title(page, 'Graph');
        await expectInMiddle(page, OTHER);
    });

    test('Undo before the first layout has settled ends on who was the focal person', async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await page.addInitScript((id) => {
            if (!localStorage.getItem('legacy-graph-focal-v1')) localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: id }, version: 1 }));
        }, OTHER);
        await gotoPerson(page);
        await button(topBar(page), 'View on graph').click();
        await expect(page.getByPlaceholder('Focal person…')).toHaveValue(NAME);
        await page.getByRole('button', { name: 'Undo' }).click();
        await expect(page.getByPlaceholder('Focal person…')).toHaveValue('Person Number5');
        // Past the end of the layout (150 ticks), when the camera moves once more
        await page.waitForTimeout(5000);
        await expectInMiddle(page, OTHER);
    });

    // The production build: React's double mount in development takes another way through this
    test('an event more or less: the map stays where it was', async ({ page }) => {
        await fakePages(page);
        let count = 6;
        const event = (i: number) => ({
            id: `event-${i}`, person_id: PERSON_ID, person_name: NAME, type: 'birth', lat: 64.15, lng: -21.94,
            sort_date: `${1850 + i * 10}-01-01`, sort_end_date: null, has_assets: false, place_name: 'Millbrook',
        });
        await page.route(url => url.pathname === '/api/map/events', route => route.fulfill({
            json: { events: Array.from({ length: count }, (_, i) => event(i)), extent: { minDate: '1850-01-01', maxDate: '1980-01-01', bbox: [-22, 64, -21, 65] } },
        }));
        await page.clock.install();
        await page.setViewportSize(DESKTOP);
        await page.goto(`${AUTH_BASE}/map?event=event-0`);
        const link = page.getByRole('link', { name: NAME });
        await expect(link).toBeVisible({ timeout: 30_000 });
        await expect.poll(async () => (await camera(page)).lat).toBeGreaterThan(60);
        await page.waitForTimeout(800);
        await page.evaluate(() => (window as unknown as { __map: Camera }).__map.jumpTo({ center: [10, 50], zoom: 4 }));
        await link.click();
        await title(page, NAME);
        count = 7;
        await page.clock.fastForward(40_000); // the map's events are out of date
        const loaded = page.waitForResponse(/\/api\/map\/events/);
        await back(page, 'Map').click();
        await loaded;
        await page.waitForTimeout(1000);
        const now = await camera(page);
        expect(now.zoom).toBeCloseTo(4, 1);
        expect(now.lat).toBeCloseTo(50, 0);
    });
});

test('View on map shows every type of event, and Undo puts the map back as it was', async ({ page }) => {
    await fakePages(page);
    await withPlace(page);
    await page.setViewportSize(DESKTOP);
    await page.addInitScript((id) => {
        if (localStorage.getItem('legacy-graph-focal-v1')) return;
        localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: id }, version: 1 }));
        localStorage.setItem('legacy-graph-map-prefs-v1', JSON.stringify({ state: { scope: 'all', granularity: 'decade', speed: 1, loop: false, eventTypes: ['marriage'] }, version: 1 }));
    }, OTHER);
    const types = () => page.evaluate(() => JSON.parse(localStorage.getItem('legacy-graph-map-prefs-v1')!).state.eventTypes as string[] | null);
    await gotoMap(page, '?event=event-0&t=1850&t_end=1870');
    await page.getByRole('link', { name: NAME }).click();
    await button(topBar(page), 'View on map').click();
    await expect(page).toHaveURL(/scope=focal.*t=1921&t_end=1963/);
    expect(await types()).toBeNull();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page).toHaveURL(/t=1850&t_end=1870/);
    await expect(page).not.toHaveURL(/scope=/);
    await expect(page.getByPlaceholder('Focal person…')).toHaveValue('Person Number5');
    expect(await types()).toEqual(['marriage']);
});

test('Open on Graph in the map\'s drawer has the person in the middle', async ({ page }) => {
    await fakePages(page);
    await page.setViewportSize(DESKTOP);
    await openGraph(page);
    await findPerson(page);
    await gotoMap(page, '?event=event-0');
    await page.getByRole('link', { name: 'Open on Graph' }).click();
    await title(page, 'Graph');
    await expectInMiddle(page, PERSON_ID);
});

for (const mode of ['fan', 'pedigree'] as const) {
    test(`View on graph shows the ${mode} from its start position`, async ({ page }) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await page.addInitScript(({ id, mode }) => {
            if (localStorage.getItem('dashboard-state-v1')) return;
            localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode: mode }));
            localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: id }, version: 1 }));
        }, { id: PERSON_ID, mode });
        await page.goto('/');
        const chart = page.getByTestId(mode === 'fan' ? 'fan-chart-svg' : 'pedigree-svg');
        const transform = () => chart.locator('> g').getAttribute('transform');
        await expect(chart).toBeVisible();
        await page.waitForTimeout(500);
        const start = await transform();
        const box = (await chart.boundingBox())!;
        await page.mouse.move(box.x + 30, box.y + 200);
        await page.mouse.down();
        await page.mouse.move(box.x + 180, box.y + 260, { steps: 5 });
        await page.mouse.up();
        await expect.poll(transform).not.toBe(start);
        await page.waitForTimeout(500);
        await page.goto(`/people/${PERSON_ID}`);
        await button(topBar(page), 'View on graph').click();
        await expect(chart).toBeVisible();
        await expect.poll(transform).toBe(start);
    });
}

test('Back to a list or a search finds what was searched for', async ({ page }) => {
    await fakePages(page);
    await page.setViewportSize(DESKTOP);
    await page.goto('/people');
    await page.getByPlaceholder(/filter|search/i).first().fill('Found');
    await page.getByText('Found Person0').first().click();
    await back(page, 'People').click();
    await title(page, 'People');
    await expect(page.getByPlaceholder(/filter|search/i).first()).toHaveValue('Found');
    await expect(page.getByText('Found Person0').first()).toBeVisible();

    await page.goto('/search');
    await page.getByPlaceholder('Search people, stories, places…').fill('Found');
    await page.getByText('Found Person0').first().click();
    await back(page, 'Search').click();
    await title(page, 'Search');
    await expect(page.getByPlaceholder('Search people, stories, places…')).toHaveValue('Found');
});

test.describe('Before the graph has settled', () => {
    const viewOnGraph = async (page: Page) => {
        await fakePages(page);
        await page.setViewportSize(DESKTOP);
        await gotoPerson(page);
        await button(topBar(page), 'View on graph').click();
        await title(page, 'Graph');
        await expect(page.locator('canvas').first()).toBeVisible();
    };

    test('who moves the graph keeps their view', async ({ page }) => {
        await viewOnGraph(page);
        await page.waitForTimeout(300);
        const box = (await page.locator('canvas').first().boundingBox())!;
        await page.mouse.move(box.x + 60, box.y + 60);
        await page.mouse.down();
        await page.mouse.move(box.x + 260, box.y + 160, { steps: 5 });
        await page.mouse.up();
        await page.waitForTimeout(500);
        const { zoom } = await saved(page);
        expect(zoom).not.toBeNull();
        await page.waitForTimeout(5000); // past the end of the layout
        const now = (await saved(page)).zoom!;
        expect(now.k).toBeCloseTo(zoom!.k, 2);
        expect(now.cx).toBeCloseTo(zoom!.cx, 0);
        expect(now.cy).toBeCloseTo(zoom!.cy, 0);
    });

    test('who leaves finds the person in the middle on coming back', async ({ page }) => {
        await viewOnGraph(page);
        await page.waitForTimeout(700);
        await page.goBack();
        await title(page, NAME);
        await page.goForward();
        await title(page, 'Graph');
        await expectInMiddle(page, PERSON_ID);
    });
});

for (const later of [true, false]) {
    test(`View on graph has someone added since the graph was loaded in the middle (${later ? 'a minute later' : 'at once'})`, async ({ page }) => {
        await fakePages(page);
        const NEW = 'N_dlg-found-0';
        const nodes = [1950, 1900, 1890, 1880].map((birthYear, i) => ({
            id: i ? `N_dlg-row-${i}` : PERSON_ID, label: i ? `Person Number${i}` : NAME, sex: 'F', birthYear, deathYear: null, birthPlace: null, deathPlace: null, primaryAsset: null,
        }));
        const added = { ...nodes[0], id: NEW, label: 'Found Person0', birthYear: 1800 };
        let shown = nodes;
        await page.route(url => url.pathname === '/api/graph', async (route) => {
            const json = { nodes: shown, edges: [] };
            await new Promise(resolve => setTimeout(resolve, 400)); // after the graph shows whom it had
            await route.fulfill({ json });
        });
        await page.route(url => url.pathname === '/api/people', route => route.request().method() === 'POST'
            ? route.fulfill({ status: 201, json: person(NEW, 'Found', 'Person0') }) : route.fallback());
        await page.setViewportSize(DESKTOP);
        await openGraph(page);
        await settled(page);
        await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' }).click();
        await title(page, 'People');
        shown = [...nodes, added];
        if (later) {
            await page.locator('a[href^="/people/N_dlg"]').first().click();
            await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 60_000; });
            await page.evaluate((id) => (window as unknown as { __TSR_ROUTER__: { navigate(o: object): void } }).__TSR_ROUTER__.navigate({ to: '/people/$id', params: { id } }), NEW);
        } else {
            await button(topBar(page), 'New Person').click();
            const dialog = page.getByRole('dialog');
            await dialog.getByPlaceholder('Given name').fill('Found');
            await dialog.getByRole('button', { name: /^Create/ }).click();
        }
        await expect(page).toHaveURL(new RegExp(NEW));
        await button(topBar(page), 'View on graph').click();
        await title(page, 'Graph');
        await expect.poll(async () => NEW in (await saved(page)).positions, { timeout: 10_000 }).toBe(true);
        await expect(async () => {
            const zoom = await settled(page);
            const at = (await saved(page)).positions[NEW];
            expect(Math.abs(zoom.cx - at.x)).toBeLessThan(2);
            expect(Math.abs(zoom.cy - at.y)).toBeLessThan(2);
        }).toPass({ timeout: 15_000 });
    });
}

// The production build: React's double mount in development takes another way through this
for (const move of [null, 'dragged', 'zoomed with the wheel'] as const) {
    test(`View on map after adding an event elsewhere ${move ? `leaves a map the user has ${move} alone` : 'has it in view'}`, async ({ page }) => {
        await fakePages(page);
        await withPlace(page);
        let answer = () => {};
        let wait = Promise.resolve();
        let bbox = [-22, 64, -21, 65];
        await page.route(url => url.pathname === '/api/map/events', async (route) => {
            await wait;
            await route.fulfill({ json: { events: [], extent: { minDate: '1921-01-01', maxDate: '1963-01-01', bbox } } });
        });
        await page.setViewportSize(DESKTOP);
        await page.goto(`${AUTH_BASE}/people/${PERSON_ID}`);
        await button(topBar(page), 'View on map').click();
        await title(page, 'Map');
        await expect.poll(async () => (await camera(page)).lat, { timeout: 30_000 }).toBeGreaterThan(64);
        await page.waitForTimeout(600);
        await page.goBack();
        await title(page, NAME);
        // Somebody added an event in Australia
        bbox = [-22, -34, 151, 65];
        wait = new Promise<void>((resolve) => { answer = resolve; });
        await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 60_000; });
        const asked = page.waitForRequest(/\/api\/map\/events/);
        await button(topBar(page), 'View on map').click();
        await title(page, 'Map');
        await asked;
        await expect.poll(async () => (await camera(page)).lat).toBeGreaterThan(64);
        await page.waitForTimeout(600);
        if (move) {
            const box = (await page.locator('.maplibregl-canvas').boundingBox())!;
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            if (move === 'dragged') {
                await page.mouse.down();
                await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2, { steps: 5 });
                await page.waitForTimeout(200); // no swing after letting go
                await page.mouse.up();
            } else await page.mouse.wheel(0, 100);
            await page.waitForTimeout(500);
        }
        const before = await camera(page);
        answer();
        if (!move) await expect.poll(async () => (await camera(page)).lng).toBeGreaterThan(50);
        else {
            await page.waitForTimeout(1200);
            const now = await camera(page);
            expect(now.zoom).toBeCloseTo(before.zoom, 2);
            expect(now.lng).toBeCloseTo(before.lng, 2);
        }
    });
}

test('an import in the open app shows its people on the graph', async ({ page }) => {
    await fakePages(page);
    let birthYear = 1950;
    await page.route(url => url.pathname === '/api/graph', route => route.fulfill({
        json: { nodes: [{ id: PERSON_ID, label: birthYear === 1950 ? NAME : 'Ida Imported', sex: 'F', birthYear, deathYear: null, birthPlace: null, deathPlace: null, primaryAsset: null }], edges: [] },
    }));
    await page.route(url => url.pathname === '/api/import/gedcom', (route) => { birthYear = 1900; return route.fulfill({ json: { imported: 1 } }); });
    await page.route(url => url.pathname === '/api/system/hydration/stream', route => route.fulfill({
        contentType: 'text/event-stream', body: 'event: complete\ndata: {}\n\n',
    }));
    await page.setViewportSize(DESKTOP);
    await openGraph(page);
    await expect(page.getByPlaceholder('Focal person…')).toHaveValue(NAME);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
    await page.locator('#gedcom-upload').setInputFiles({ name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from('0 HEAD') });
    await page.getByRole('button', { name: 'Import File' }).click();
    await page.getByRole('button', { name: 'Yes, Replace All' }).click();
    await title(page, 'Graph');
    await expect(page.getByPlaceholder('Focal person…')).toHaveValue('Ida Imported');
});

// The production build, whose map is loaded when it is first opened
test('Undo while the map is still loading holds', async ({ page }) => {
    await fakePages(page);
    await withPlace(page);
    await page.setViewportSize(DESKTOP);
    await page.addInitScript((id) => {
        if (!localStorage.getItem('legacy-graph-focal-v1')) localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: id }, version: 1 }));
    }, OTHER);
    let load = () => {};
    const loading = new Promise<void>((resolve) => { load = resolve; });
    await page.goto(`${AUTH_BASE}/people/${PERSON_ID}`);
    await expect(button(topBar(page), 'View on map')).toBeVisible();
    await page.route(/\/static\/.*\.js/, async (route) => { await loading; await route.continue(); });
    await button(topBar(page), 'View on map').click();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Map' })).toHaveCount(0);
    load();
    await title(page, 'Map');
    await expect(page.getByPlaceholder('Focal person…')).toHaveValue('Person Number5');
    await page.waitForTimeout(1000); // the map writes its address
    expect(await focal(page)).toBe(OTHER);
    await expect(page).not.toHaveURL(/scope=|t=1921/);
});

test('People left on a page that no longer exists opens on the last one', async ({ page }) => {
    await fakePages(page);
    let total = 60;
    await page.route(url => url.pathname === '/api/people', (route) => {
        const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? 0);
        const people = Array.from({ length: total }, (_, i) => ({ ...PEOPLE[i % PEOPLE.length], id: `N_dlg-row-${i}` }));
        return route.fulfill({ json: { people: people.slice(offset, offset + 50), totalCount: total } });
    });
    await page.setViewportSize(DESKTOP);
    await page.goto('/people');
    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.getByText('Page 2 of 2')).toBeVisible();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
    await title(page, 'Settings');
    total = 40;
    await page.evaluate(() => { const now = Date.now.bind(Date); Date.now = () => now() + 3_600_000; });
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'People' }).click();
    await title(page, 'People');
    await expect(page.getByText('40 people')).toBeVisible();
    await expect(page.locator('a[href="/people/N_dlg-row-0"]')).toBeVisible();
});
