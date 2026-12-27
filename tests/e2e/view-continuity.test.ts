import { test, expect, type Page } from '@playwright/test';
import { DESKTOP, PERSON_ID, PHONE, button, fakePages, gotoMap, gotoPerson, person, topBar } from './fakePages';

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
        expect(Math.abs(cy - (await saved(page)).positions[OTHER].y)).toBeLessThan(1);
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
        await back(page, NAME).click();
        await title(page, NAME);
        await expect(back(page, 'People')).toBeVisible();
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
            const zoom = await settled(page);
            const at = (await saved(page)).positions[PERSON_ID];
            expect(Math.abs(zoom.cx - at.x)).toBeLessThan(2);
            expect(Math.abs(zoom.cy - at.y)).toBeLessThan(2);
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
        const zoom = await settled(page);
        expect(Math.abs(zoom.cy - (await saved(page)).positions[PERSON_ID].y)).toBeLessThan(2);
        expect(Math.abs(zoom.cx - (await saved(page)).positions[PERSON_ID].x)).toBeLessThan(2);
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
