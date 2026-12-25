import { test, expect, type Locator, type Page, type Route } from '@playwright/test';

// The People and Assets lists by width (SPECIFICATION.md §6.6 and §6.10, docs/responsive-plan.md
// step 4). The lists' API responses are faked, so the content (long names, missing dates, tall
// cards) is the same on every run and no other test's data matters. tests/api/PeopleSort.test.ts
// covers the server's side of sorting; responsive.test.ts runs both pages on real data.

const PHONE = { width: 390, height: 844 };
const PHONE_TURNED = { width: 844, height: 390 };
const TABLET = { width: 820, height: 1180 };
const DESKTOP = { width: 1440, height: 900 };
const WIDE = { width: 1920, height: 1080 };
type Size = { width: number; height: number };

const PNG_BYTES = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

const body = (page: Page) => page.getByTestId('page-body');
const topBar = (page: Page) => page.getByRole('banner');
const chipRow = (page: Page) => page.getByTestId('page-toolbar').locator('[data-scroll-x]');
const button = (scope: Page | Locator, name: string) => scope.getByRole('button', { name, exact: true });

/** Resizes, then waits until the list has laid itself out for the new size. */
async function resize(page: Page, size: Size) {
    await page.setViewportSize(size);
    await settled(page);
}

/** Waits until every list item keeps its place for ten frames in a row. */
async function settled(page: Page) {
    await page.evaluate(async () => {
        await document.fonts.ready;
        const frame = () => new Promise(r => requestAnimationFrame(r));
        const snapshot = () => [...document.querySelectorAll('[data-testid="page-body"] [data-index], [data-testid="page-body"] img')]
            .map(e => { const b = e.getBoundingClientRect(); return `${b.x},${b.y},${b.width},${b.height}`; }).join('|');
        let last = snapshot();
        for (let same = 0; same < 10;) {
            await frame();
            const now = snapshot();
            same = now === last ? same + 1 : 0;
            last = now;
        }
    });
}

/** Errors the page logs from now on. */
function consoleErrors(page: Page) {
    const errors: string[] = [];
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    return errors;
}

/** Goes offline and back once what the page has is stale, with `path` failing from now on, and
 *  waits until the client has given up on it. */
async function failRefresh(page: Page, path: string) {
    let failed = 0;
    await page.route(url => url.pathname === path, route => { failed++; return route.fulfill({ status: 400, json: { error: 'no', code: 'VALIDATION_ERROR' } }); });
    await page.clock.install();
    await page.clock.fastForward(61_000);
    await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
    await expect.poll(async () => { await page.clock.fastForward(5_000); return failed; }).toBeGreaterThanOrEqual(4);
    await page.clock.fastForward(5_000);
}

// ── People ────────────────────────────────────────────────────────────────

const PEOPLE_COUNT = 120;
const LONG_NAME = 'Wilhelmina-Philippa Featherstonehaugh-Cholmondeley-Marjoribanks of Upper Tidmarsh';
const MANY_TAGS = ['seafaring-branch', 'needs-verification', 'photographed', 'emigrated', 'weaver'];

/** Invented people. The first few have the awkward content. */
const PEOPLE = Array.from({ length: PEOPLE_COUNT }, (_, i) => ({
    id: `N_list-${i}`,
    names: [i === 1 ? { first: LONG_NAME, last: 'Smythe' } : { first: 'Person', last: `Number${i}` }],
    sex: 'U',
    birthDate: i === 2 || i === 3 ? undefined : i === 1 ? 'between 12 SEP 1901 and 14 SEP 1902' : `${(i % 28) + 1} MAR 1901`,
    deathDate: i === 2 || i === 4 ? undefined : '4 JUN 1970',
    tags: i % 3 === 1 ? MANY_TAGS : [],
    assetCount: i,
    last_modified: '2020-01-01T00:00:00.000Z',
}));

const row = (page: Page, i: number) => body(page).locator(`[data-index="${i}"]`);

/** Serves PEOPLE by page, and returns the queries asked for, newest last. The first person's
 *  first name is the order the list was asked for ("name asc"), so a test can see which list
 *  shows, cached or not. */
async function fakePeople(page: Page, people = PEOPLE) {
    const queries: URLSearchParams[] = [];
    await page.route(url => url.pathname === '/api/people', async route => {
        const q = new URL(route.request().url()).searchParams;
        queries.push(q);
        const offset = Number(q.get('offset'));
        const shown = people.slice(offset, offset + Number(q.get('limit')));
        if (shown[0]) shown[0] = { ...shown[0], names: [{ ...shown[0].names[0], first: `${q.get('sort')} ${q.get('order')}` }] };
        await route.fulfill({ json: { people: shown, totalCount: people.length } });
    });
    return {
        queries,
        last: () => { const q = queries.at(-1); return q && `${q.get('sort')} ${q.get('order')} ${q.get('offset')}`; },
    };
}

async function openPeople(page: Page, size: Size) {
    await page.setViewportSize(size);
    await page.goto('/people');
    await expect(row(page, 0)).toBeVisible();
    await settled(page);
}

/** The scroller the rows are in, and the space its rows can show in (below a sticky heading). */
async function peopleGeometry(page: Page) {
    return body(page).evaluate((root) => {
        const rows = [...root.querySelectorAll<HTMLElement>('[data-index]')];
        let scroller: HTMLElement = rows[0];
        while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement!;
        const box = scroller.getBoundingClientRect();
        const heading = [...root.querySelectorAll('button, div')].find(e => e.textContent?.trim() === 'Name');
        const top = Math.max(box.top, heading?.getBoundingClientRect().bottom ?? 0);
        const boxes = rows
            .map(r => { const b = r.getBoundingClientRect(); return { index: Number(r.dataset.index), top: b.top, bottom: b.bottom }; })
            .sort((a, b) => a.top - b.top);
        return { top, bottom: box.bottom, boxes, atEnd: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1 };
    });
}

/** Rows follow each other with no gap or overlap, and fill the space they can show in. */
async function expectRowsTile(page: Page, what: string) {
    const { top, bottom, boxes, atEnd } = await peopleGeometry(page);
    for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i].index, `${what}: order`).toBe(boxes[i - 1].index + 1);
        expect(Math.abs(boxes[i].top - boxes[i - 1].bottom), `${what}: between rows ${boxes[i - 1].index} and ${boxes[i].index}`).toBeLessThanOrEqual(1);
    }
    expect(boxes[0].top, `${what}: filled from the top`).toBeLessThanOrEqual(top + 1);
    if (!atEnd) expect(boxes.at(-1)!.bottom, `${what}: filled to the bottom`).toBeGreaterThanOrEqual(bottom - 1);
}

/** The index of the first row at least half visible. */
async function topPerson(page: Page): Promise<number> {
    const { top, boxes } = await peopleGeometry(page);
    return boxes.find(b => (b.top + b.bottom) / 2 >= top - 1)!.index;
}

async function scrollPeople(page: Page, toRow: number) {
    await body(page).evaluate((root, toRow) => {
        let e = root.querySelector<HTMLElement>('[data-index]')!;
        const height = e.getBoundingClientRect().height;
        while (!/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement!;
        e.scrollTop = toRow * height;
    }, toRow);
    await settled(page);
}

test.describe('People', () => {
    test('phone: a card per person, and no table headings', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, PHONE);
        await expect(row(page, 0)).toContainText('last_modified desc Number0');
        await expect(row(page, 0)).toContainText('1 MAR 1901 – 4 JUN 1970');
        // Missing dates
        await expect(row(page, 2)).toContainText('—');
        await expect(row(page, 3)).toContainText('d. 4 JUN 1970');
        await expect(row(page, 4)).toContainText('b. 5 MAR 1901');
        // The table's own headings and cells are gone (the sort chips are in the toolbar)
        for (const name of ['Name', 'Born', 'Died', 'Tags', 'Assets']) {
            await expect(body(page).getByText(name, { exact: true })).toHaveCount(0);
        }
        await expect(body(page).getByText(MANY_TAGS[0])).toHaveCount(0);
        // The name has the card's width to itself, and a long one is cut, not wrapped
        const card = (await row(page, 0).boundingBox())!;
        const long = (await row(page, 1).getByText(LONG_NAME).boundingBox())!;
        expect(long.width).toBeGreaterThan(card.width * 0.7);
        expect(long.x + long.width).toBeLessThanOrEqual(card.x + card.width);
        expect((await row(page, 1).boundingBox())!.height).toBe(card.height);
        await expectRowsTile(page, 'phone');
        await row(page, 5).click();
        await expect(page).toHaveURL(/\/people\/N_list-5$/);
    });

    test('phone: every sort is a chip in the toolbar, last edited first', async ({ page }) => {
        const people = await fakePeople(page);
        await openPeople(page, PHONE);
        const chips = chipRow(page).getByRole('button');
        await expect(chips).toHaveText(['Last edited', 'Name', 'Born', 'Died', 'Tags', 'Assets']);
        const chip = (name: string) => button(chipRow(page), name);
        await expect(chip('Last edited')).toHaveAttribute('aria-pressed', 'true');
        expect(people.last()).toBe('last_modified desc 0');

        for (const [name, field, first, second] of [
            ['Name', 'name', 'asc', 'desc'], ['Born', 'birthDate', 'asc', 'desc'], ['Died', 'deathDate', 'asc', 'desc'],
            ['Tags', 'tags', 'asc', 'desc'], ['Assets', 'assetCount', 'desc', 'asc'], ['Last edited', 'last_modified', 'desc', 'asc'],
        ]) {
            await chip(name).click();
            await expect(chip(name)).toHaveAttribute('aria-pressed', 'true');
            await expect(row(page, 0)).toContainText(`${field} ${first}`);
            await chip(name).click();
            await expect(row(page, 0)).toContainText(`${field} ${second}`);
            await expect(chip(name)).toHaveAttribute('aria-description', second === 'asc' ? 'ascending' : 'descending');
            await expect(chipRow(page).locator('[aria-pressed="true"]')).toHaveCount(1);
        }
    });

    test('tablet: no Tags or Assets columns; their sorts are chips', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, TABLET);
        await expect(button(body(page), 'Name')).toBeVisible();
        await expect(button(body(page), 'Born')).toBeVisible();
        await expect(button(body(page), 'Died')).toBeVisible();
        await expect(body(page).getByText('Tags', { exact: true })).toHaveCount(0);
        await expect(body(page).getByText('Assets', { exact: true })).toHaveCount(0);
        await expect(body(page).getByText(MANY_TAGS[0])).toHaveCount(0);
        for (const name of ['Last edited', 'Tags', 'Assets']) await expect(button(topBar(page), name)).toBeVisible();
        for (const name of ['Name', 'Born', 'Died']) await expect(button(topBar(page), name)).toHaveCount(0);
    });

    test('desktop: every column heading sorts, and a chip goes back to last edited', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, DESKTOP);
        for (const [name, wanted] of [
            ['Name', 'name asc'], ['Born', 'birthDate asc'], ['Died', 'deathDate asc'],
            ['Tags', 'tags asc'], ['Assets', 'assetCount desc'],
        ]) {
            await button(body(page), name).click();
            await expect(row(page, 0)).toContainText(wanted);
            await expect(button(body(page), name)).toHaveAttribute('aria-pressed', 'true');
            await expect(button(body(page), name)).toHaveAttribute('aria-description', wanted.endsWith('asc') ? 'ascending' : 'descending');
        }
        await expect(button(topBar(page), 'Tags')).toHaveCount(0);
        await button(topBar(page), 'Last edited').click();
        await expect(row(page, 0)).toContainText('last_modified desc');
    });

    for (const [name, size, columns] of [
        ['narrowest tablet', { width: 768, height: 1024 }, 4], ['tablet', TABLET, 4],
        ['narrowest desktop', { width: 1280, height: 800 }, 6], ['wide desktop', WIDE, 6],
    ] as const) {
        test(`headings, rows and loading rows share their columns, and Name keeps its width (${name})`, async ({ page }) => {
            const cellsOf = (selector: string) => body(page).locator(selector).first().evaluate((e) => {
                // The heading: the grid that holds it
                let grid = e as HTMLElement;
                while (getComputedStyle(grid).display !== 'grid') grid = grid.parentElement!;
                return { tracks: getComputedStyle(grid).gridTemplateColumns.split(' ').map(parseFloat), x: grid.getBoundingClientRect().x };
            });
            // Hold the people back to see the loading rows
            let release = () => {};
            const held = new Promise<void>(r => { release = r; });
            const slow = async (route: Route) => { await held; await route.fallback(); };
            await fakePeople(page);
            await page.route(url => url.pathname === '/api/people', slow);
            await page.setViewportSize(size);
            await page.goto('/people');
            await expect(button(body(page), 'Name')).toBeVisible();
            const heading = await cellsOf('button');
            expect(heading.tracks).toHaveLength(columns);
            expect(await cellsOf('[data-slot="skeleton"]')).toEqual(heading);
            release();
            await expect(row(page, 1)).toBeVisible();
            await settled(page);
            expect(await cellsOf('button')).toEqual(heading);
            // Row 1 has the longest name and dates and the most tags; row 0 has none
            expect(await cellsOf('[data-index="0"]')).toEqual(heading);
            expect(await cellsOf('[data-index="1"]')).toEqual(heading);

            const nameWidth = (await row(page, 1).getByText(LONG_NAME).boundingBox())!.width;
            expect(nameWidth).toBeGreaterThanOrEqual(200);
            // Nothing in the row pokes out of its cell or makes the row taller
            expect(await row(page, 1).evaluate(r => [...r.children].filter(c => c.scrollWidth > c.clientWidth
                && getComputedStyle(c).textOverflow !== 'ellipsis').length)).toBe(0);
            expect((await row(page, 1).boundingBox())!.height).toBe((await row(page, 0).boundingBox())!.height);
        });
    }

    test('the sort order survives every width', async ({ page }) => {
        const people = await fakePeople(page);
        await openPeople(page, DESKTOP);
        await button(body(page), 'Tags').click();
        await button(body(page), 'Tags').click();
        await expect.poll(people.last).toBe('tags desc 0');
        const asked = people.queries.length;
        await resize(page, TABLET);
        await expect(button(topBar(page), 'Tags')).toHaveAttribute('aria-pressed', 'true');
        await resize(page, PHONE);
        await expect(button(chipRow(page), 'Tags')).toHaveAttribute('aria-pressed', 'true');
        await resize(page, DESKTOP);
        await expect(button(body(page), 'Tags')).toHaveAttribute('aria-pressed', 'true');
        expect(people.queries.slice(asked).filter(q => q.get('sort') !== 'tags' || q.get('order') !== 'desc')).toEqual([]);
    });

    test('resizing while scrolled down keeps the same people in view, with no gaps', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, PHONE);
        await scrollPeople(page, 20);
        const first = await topPerson(page);
        expect(first).toBe(20);
        // Round twice: it must not drift either
        for (const [i, size] of [PHONE_TURNED, PHONE, TABLET, WIDE, DESKTOP, PHONE_TURNED, PHONE].entries()) {
            await resize(page, size);
            await expectRowsTile(page, `step ${i}, ${size.width}px`);
            expect(await topPerson(page), `step ${i}, ${size.width}px: first person`).toBe(first);
        }
        // And scrolling on still works from there
        await scrollPeople(page, 30);
        await expectRowsTile(page, 'after scrolling on');
        expect(await topPerson(page)).toBe(30);
    });

    test('a new sort or page stays at the top when the layout changes next', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, PHONE);
        await scrollPeople(page, 25);
        await button(page, 'Name').click();
        await expect(row(page, 0)).toContainText('name asc');
        await settled(page);
        await resize(page, PHONE_TURNED);
        expect(await topPerson(page)).toBe(0);
        await scrollPeople(page, 25);
        await button(page, 'Next').click();
        await expect(row(page, 0)).toContainText('Number50');
        await settled(page);
        await resize(page, DESKTOP);
        expect(await topPerson(page)).toBe(0);
    });

    test('a loaded list stays when a later refresh fails', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, DESKTOP);
        await failRefresh(page, '/api/people');
        await expect(page.getByText('Failed to load people. Is the backend running?')).toHaveCount(0);
        await expect(row(page, 0)).toBeVisible();
    });

    test('a focused name keeps the focus when the layout changes', async ({ page }) => {
        await fakePeople(page);
        await openPeople(page, DESKTOP);
        await scrollPeople(page, 20);
        const link = (i: number) => row(page, i).getByRole('link');
        await link(22).focus();
        for (const size of [PHONE, PHONE_TURNED, PHONE, DESKTOP]) {
            await resize(page, size);
            await expect(link(22)).toBeFocused();
            expect(await topPerson(page), 'the list has not moved').toBe(20);
        }
        await page.keyboard.press('Tab');
        await expect(link(23)).toBeFocused();
        // Focus that has moved on isn't taken back
        await button(page, 'Last edited').focus();
        await resize(page, PHONE);
        expect(await page.evaluate(() => document.activeElement?.closest('[data-index]') ?? null)).toBeNull();
    });

    for (const [name, size] of [['phone', PHONE], ['tablet', TABLET], ['desktop', DESKTOP]] as const) {
        test(`the keyboard opens a person: their name is a link (${name})`, async ({ page }) => {
            await fakePeople(page);
            await openPeople(page, size);
            const link = (i: number) => row(page, i).getByRole('link');
            await expect(link(5)).toHaveAccessibleName('Person Number5');
            await expect(link(5)).toHaveAttribute('href', '/people/N_list-5');
            // One stop per person, in order, also past the rows rendered at first
            await link(0).focus();
            for (let i = 1; i <= 45; i++) {
                await page.keyboard.press('Tab');
                await expect(link(i)).toBeFocused();
                // The rows after it are there before the next press: a script can press faster than a frame
                await expect(link(Math.min(i + 5, 49))).toBeAttached();
            }
            const inView = async (i: number) => {
                await settled(page);
                const { top, bottom } = await peopleGeometry(page);
                const b = (await link(i).boundingBox())!;
                expect(b.y, `row ${i} below the headings`).toBeGreaterThanOrEqual(top);
                expect(b.y + b.height, `row ${i} above the bottom`).toBeLessThanOrEqual(bottom);
            };
            await inView(45);
            await expectRowsTile(page, 'after tabbing down');
            // And back up, never under the sticky headings
            for (let i = 44; i >= 20; i--) {
                await page.keyboard.press('Shift+Tab');
                await expect(link(i)).toBeFocused();
                await inView(i);
            }
            expect(await link(20).evaluate(e => getComputedStyle(e).boxShadow + getComputedStyle(e).outlineStyle), 'visible focus').not.toMatch(/^nonenone$/);
            await page.keyboard.press('Enter');
            await expect(page).toHaveURL(/\/people\/N_list-20$/);
            // One entry in the history, not two
            await page.goBack();
            await expect(page).toHaveURL(/\/people$/);
        });

        test(`the whole row opens a person, once; a modified click only opens a tab (${name})`, async ({ page, context }) => {
            await fakePeople(page);
            await openPeople(page, size);
            for (const target of [row(page, 3).getByRole('link'), row(page, 3)]) {
                const box = (await target.boundingBox())!;
                // The row: its right end, away from the name
                await target.click({ position: { x: box.width - 6, y: box.height / 2 } });
                await expect(page).toHaveURL(/\/people\/N_list-3$/);
                await page.goBack();
                await expect(page).toHaveURL(/\/people$/);
                await expect(row(page, 3)).toBeVisible();
            }
            const [tab] = await Promise.all([
                context.waitForEvent('page'),
                row(page, 3).getByRole('link').click({ modifiers: ['ControlOrMeta'] }),
            ]);
            await expect(tab).toHaveURL(/\/people\/N_list-3$/);
            await expect(page).toHaveURL(/\/people$/);
        });
    }

    test('turning the page or changing the sort starts from the top', async ({ page }) => {
        await fakePeople(page);
        for (const size of [PHONE, DESKTOP]) {
            await openPeople(page, size);
            // Visited once, so that coming back to it is instant (cached)
            await button(page, 'Next').click();
            await expect(row(page, 0)).toContainText('Number50');
            await button(page, 'Previous').click();
            await expect(row(page, 0)).toContainText('Number0');
            await scrollPeople(page, 30);
            await button(page, 'Next').click();
            await expect(page.getByText('Page 2 of 3')).toBeVisible();
            await expect(row(page, 0)).toContainText('Number50');
            await settled(page);
            expect(await topPerson(page)).toBe(0);
            await scrollPeople(page, 30);
            await button(page, 'Name').click();
            await expect(row(page, 0)).toContainText('name asc');
            await expect(page.getByText('Page 1 of 3')).toBeVisible();
            await settled(page);
            expect(await topPerson(page)).toBe(0);
            await expect(button(page, 'Next')).toBeInViewport({ ratio: 1 });
        }
    });

    for (const [name, size] of [['phone', PHONE], ['desktop', DESKTOP]] as const) {
        test(`search results are ranked, so there is nothing to sort by (${name})`, async ({ page }) => {
            await fakePeople(page);
            await page.route(url => url.pathname === '/api/search', route => {
                const q = new URL(route.request().url()).searchParams.get('q');
                const found = q === 'number7' ? [PEOPLE[7]] : [];
                return route.fulfill({ json: { people: found, stories: [], places: [], totalCounts: { people: found.length, stories: 0, places: 0 } } });
            });
            await openPeople(page, size);
            await page.getByPlaceholder('Search all people…').fill('number7');
            await expect(page.getByText('1 result', { exact: true })).toBeVisible();
            await expect(row(page, 0)).toContainText('Person Number7');
            for (const sort of ['Last edited', 'Name', 'Born', 'Died']) await expect(button(page, sort)).toHaveCount(0);
            if (size === DESKTOP) await expect(body(page).getByText('Born', { exact: true })).toBeVisible();
            await page.getByPlaceholder('Search all people…').fill('nobody');
            await expect(page.getByText('No people matching "nobody"')).toBeInViewport({ ratio: 1 });
            await page.getByPlaceholder('Search all people…').fill('');
            await expect(button(page, 'Last edited')).toBeVisible();
        });

        test(`a found person's dates are as written, everywhere people are searched (${name})`, async ({ page }) => {
            const found = { ...PEOPLE[7], names: [{ first: 'Zebedee', last: 'Fairweather' }], birthDate: '2 MAY 1928' };
            await fakePeople(page);
            await page.route(url => url.pathname === '/api/search', route => route.fulfill({
                json: { people: [found], stories: [], places: [], totalCounts: { people: 1, stories: 0, places: 0 } },
            }));
            await page.setViewportSize(size);
            // The @mention popup and the person pickers show only the year
            await page.goto('/stories/new');
            await page.locator('.ProseMirror').click();
            await page.keyboard.type('@zeb');
            await expect(page.locator('[data-mention-list]').getByRole('button')).toHaveText('Zebedee Fairweatherb. 1928');
            await page.goto('/search?q=zebedee');
            await expect(body(page).getByText('2 MAY 1928', { exact: true })).toBeVisible();
        });

        test(`a long written date leaves room for the name in the person pickers (${name})`, async ({ page }) => {
            const found = { ...PEOPLE[1], names: [{ first: 'Theodosia', last: 'Fairweather' }] };
            await page.route(url => url.pathname === '/api/search', route => route.fulfill({
                json: { people: [found], stories: [], places: [], totalCounts: { people: 1, stories: 0, places: 0 } },
            }));
            await page.route(/\/api\/people\/N_list-7/, route => route.fulfill({ json: { ...PEOPLE[7], assets: [], events: [], timeline: [] } }));
            await page.setViewportSize(size);
            const expectWholeName = async (picker: Locator) => {
                await picker.fill('theo');
                const option = page.getByRole('dialog').getByRole('button', { name: /Theodosia Fairweather/ });
                await expect(option).toContainText('b. 1901');
                expect(await option.getByText('Theodosia Fairweather').evaluate(e => e.scrollWidth - e.clientWidth)).toBe(0);
            };
            await page.goto('/people/N_list-7');
            await button(topBar(page), 'Add Event').click();
            await page.getByRole('dialog').getByRole('button', { name: 'Birth', exact: true }).click();
            await page.getByRole('option', { name: 'Marriage' }).click();
            await expectWholeName(page.getByPlaceholder('Search people...'));
            await page.goto('/people/N_list-7');
            await button(page, 'Manage Relationships').click();
            await expectWholeName(page.getByPlaceholder('Search people...'));
        });

        test(`empty and failed lists say so (${name})`, async ({ page }) => {
            await fakePeople(page, []);
            await page.setViewportSize(size);
            await page.goto('/people');
            await expect(page.getByText('No people found in the graph')).toBeInViewport({ ratio: 1 });
            await page.route(url => url.pathname === '/api/people', route => route.fulfill({ status: 400, json: { error: 'no', code: 'VALIDATION_ERROR' } }));
            await page.reload();
            await expect(page.getByText('Failed to load people. Is the backend running?')).toBeInViewport({ ratio: 1, timeout: 20_000 });
        });
    }
});

// ── Assets ────────────────────────────────────────────────────────────────

const ASSET_COUNT = 120;
const UNBROKEN = 'x'.repeat(120);

/** Invented files: every fifth card is taller, and the first few have the awkward content. */
const ASSETS = Array.from({ length: ASSET_COUNT }, (_, i) => ({
    filename: i === 0 ? `000-${UNBROKEN}.png` : i === 1 ? `001-${UNBROKEN}` : `${String(i).padStart(3, '0')}-picture.png`,
    size: 12_345,
    mimeType: 'image/png',
    isOrphan: false,
    metadata: {
        ...(i === 0 ? { name: UNBROKEN, date: '1901-03-03', location: { name: UNBROKEN } } : {}),
    },
    referencedBy: {
        people: i % 5 === 0 ? ['N_list-1', 'N_list-2', 'N_list-3', 'N_list-4'] : [],
        stories: i % 5 === 0 ? [{ id: 's1', title: UNBROKEN }, { id: 's2', title: 'The mill' }, { id: 's3', title: 'The sea' }] : [],
        events: [],
    },
}));

async function fakeAssets(page: Page) {
    await page.route(url => url.pathname === '/api/assets', route => route.fulfill({ json: { assets: ASSETS, totalCount: ASSETS.length } }));
    await page.route(url => url.pathname.startsWith('/assets/'), route => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }));
    await page.route(/\/api\/people\/N_list-/, route => {
        const person = PEOPLE.find(p => route.request().url().includes(`${p.id}?`) || route.request().url().endsWith(p.id));
        return route.fulfill({ json: { ...person, assets: [], events: [], timeline: [] } });
    });
}

async function openAssets(page: Page, size: Size) {
    await page.setViewportSize(size);
    await page.goto('/assets');
    await expect(body(page).locator('img').first()).toBeVisible();
    await settled(page);
}

interface Card { n: number; x: number; top: number; right: number; bottom: number; inner: number }

/** Every card on the page, in order: the box around each picture or document icon. */
async function cards(page: Page): Promise<Card[]> {
    return body(page).evaluate(root => [...root.querySelectorAll<HTMLElement>('.bg-card')].map(card => {
        const b = card.getBoundingClientRect();
        // The rightmost edge of anything drawn in the card: a cut-off badge still counts
        const inner = Math.max(...[...card.querySelectorAll('*')].map(e => e.getBoundingClientRect().right));
        // Its number, from the file name in the picture's address or the title's tooltip
        const n = Number(/(\d{3})[- ](?:x|picture)/.exec(card.innerHTML)?.[1]);
        return { n, x: Math.round(b.x), top: b.top, right: b.right, bottom: b.bottom, inner };
    }));
}

/** The gallery is `columns` wide, and its rows follow each other without gaps or overlaps. */
async function expectGrid(page: Page, columns: number, what: string) {
    const all = await cards(page);
    expect(new Set(all.map(c => c.x)).size, `${what}: columns`).toBe(columns);
    const viewport = page.viewportSize()!.width;
    for (const c of all) {
        expect(c.right, `${what}: card ${c.n} on screen`).toBeLessThanOrEqual(viewport);
        expect(c.inner, `${what}: card ${c.n} holds its content`).toBeLessThanOrEqual(c.right + 0.5);
    }
    const rows: Card[][] = [];
    for (const c of all) {
        const last = rows.at(-1);
        if (last && Math.abs(last[0].top - c.top) < 1) last.push(c);
        else rows.push([c]);
    }
    for (let i = 1; i < rows.length; i++) {
        const above = Math.max(...rows[i - 1].map(c => c.bottom));
        expect(Math.abs(rows[i][0].top - above - 12), `${what}: between the rows of ${rows[i - 1][0].n} and ${rows[i][0].n}`).toBeLessThanOrEqual(1);
    }
    const view = (await body(page).boundingBox())!;
    expect(all[0].top, `${what}: filled from the top`).toBeLessThanOrEqual(view.y + 17);
    expect(Math.max(...rows.at(-1)!.map(c => c.bottom)), `${what}: filled to the bottom`).toBeGreaterThanOrEqual(view.y + view.height - 17);
}

/** The numbers of the cards at least half visible. */
async function assetsInView(page: Page): Promise<number[]> {
    const view = (await body(page).boundingBox())!;
    return (await cards(page))
        .filter(c => (c.top + c.bottom) / 2 >= view.y && (c.top + c.bottom) / 2 <= view.y + view.height)
        .map(c => c.n);
}

test.describe('Assets', () => {
    for (const [width, columns] of [[360, 2], [767, 2], [768, 3], [820, 3], [1279, 3], [1280, 4], [1536, 5], [1920, 6], [2560, 6]]) {
        test(`${columns} columns at ${width}px, each card inside its column`, async ({ page }) => {
            await fakeAssets(page);
            await openAssets(page, { width, height: 900 });
            await expectGrid(page, columns, `${width}px`);
            await body(page).evaluate(e => { e.scrollTop = e.scrollHeight / 2; });
            await settled(page);
            await expectGrid(page, columns, `${width}px, scrolled`);
        });
    }

    test('collapsing the navigation makes room for another column', async ({ page }) => {
        await fakeAssets(page);
        await openAssets(page, DESKTOP);
        await expectGrid(page, 4, 'labelled rail');
        await button(page, 'Collapse navigation').click();
        await expect(button(page, 'Expand navigation')).toBeVisible();
        await settled(page);
        await expectGrid(page, 5, 'icon rail');
    });

    test('resizing while scrolled down keeps the same pictures in view, with no gaps', async ({ page }) => {
        await fakeAssets(page);
        await openAssets(page, PHONE);
        await body(page).evaluate(e => { e.scrollTop = e.scrollHeight / 2; });
        await settled(page);
        const first = (await assetsInView(page))[0];
        expect(first).toBeGreaterThan(30);
        const errors = consoleErrors(page);
        const steps: Array<[Size, number]> = [
            [PHONE_TURNED, 3], [PHONE, 2], [PHONE_TURNED, 3], [PHONE, 2], [TABLET, 3], [WIDE, 6], [DESKTOP, 4], [PHONE, 2],
        ];
        for (const [i, [size, columns]] of steps.entries()) {
            await resize(page, size);
            await expectGrid(page, columns, `step ${i}, ${size.width}px`);
            const inView = await assetsInView(page);
            expect(inView, `step ${i}, ${size.width}px: the first picture is still in view`).toContain(first);
            expect(inView[0], `step ${i}, ${size.width}px: near the top`).toBeGreaterThan(first - columns);
        }
        expect(errors).toEqual([]);
    });

    test('the scroll height is right for the width, whatever widths came before', async ({ page }) => {
        const height = () => body(page).evaluate(e => e.scrollHeight);
        /** Within 3% of what a page opened at this size has: only the rows seen so far are measured. */
        const expectHeight = async (wanted: number, what: string) => {
            expect(Math.abs(await height() / wanted - 1), `${what}: ${await height()} px, not ${wanted}`).toBeLessThan(0.03);
        };
        await fakeAssets(page);
        const fresh = new Map<Size, number>();
        const NARROW = { width: 768, height: 900 };
        const BROAD = { width: 1279, height: 900 }; // As many columns as NARROW, but bigger cards
        for (const size of [PHONE_TURNED, WIDE, NARROW, BROAD, PHONE]) {
            await openAssets(page, size);
            fresh.set(size, await height());
        }
        for (const [i, size] of [PHONE_TURNED, PHONE, PHONE_TURNED, WIDE, NARROW, BROAD, NARROW, PHONE].entries()) {
            await resize(page, size);
            await expectHeight(fresh.get(size)!, `step ${i}, ${size.width}px`);
        }
        // Rows measured at one width don't keep that height at another, even with the same columns
        await resize(page, BROAD);
        for (let top = 0; top < await height(); top += 800) {
            await body(page).evaluate((e, top) => { e.scrollTop = top; }, top);
            await settled(page);
        }
        await body(page).evaluate(e => { e.scrollTop = 0; });
        await settled(page);
        await resize(page, NARROW);
        await expectHeight(fresh.get(NARROW)!, 'after seeing every row at another width');
        await expectGrid(page, 3, 'after seeing every row at another width');
    });

    test('a new sort or filter stays at the top when the layout changes next', async ({ page }) => {
        await fakeAssets(page);
        await openAssets(page, PHONE);
        const scrollDown = async () => {
            await body(page).evaluate(e => { e.scrollTop = e.scrollHeight / 2; });
            await settled(page);
            expect((await assetsInView(page))[0]).toBeGreaterThan(30);
        };
        await scrollDown();
        await button(page, 'Size').click();
        await expect(body(page).locator('img').first()).toBeVisible();
        await settled(page);
        await resize(page, PHONE_TURNED);
        expect((await assetsInView(page))[0]).toBe(0);
        await scrollDown();
        await button(page, 'Unlinked').click();
        await expect(page.getByText('No assets match the current filter.')).toBeVisible();
        await button(page, 'Unlinked').click();
        await expect(body(page).locator('img').first()).toBeVisible();
        await settled(page);
        await resize(page, PHONE);
        expect((await assetsInView(page))[0]).toBe(0);
    });

    test('a new sort or filter also stays at the top when the gallery was at the top already', async ({ page }) => {
        await fakeAssets(page);
        for (const name of ['Size', 'Images']) {
            await openAssets(page, PHONE);
            // Visited once, so that the list is replaced at once (cached), never empty
            await button(page, name).click();
            await expect(body(page).locator('img').first()).toBeVisible();
            await button(page, name === 'Size' ? 'Name' : 'All').click();
            await settled(page);
            // Its second row on top: that row's first picture is in the first row of 3
            await body(page).evaluate((e) => {
                const second = e.querySelector('[data-index="1"]')!;
                e.scrollTop += second.getBoundingClientRect().top - e.getBoundingClientRect().top;
            });
            await settled(page);
            expect((await assetsInView(page))[0]).toBe(2);
            await resize(page, PHONE_TURNED);
            expect((await assetsInView(page))[0]).toBe(0);
            await button(page, name).click();
            await expect(body(page).locator('img').first()).toBeVisible();
            await settled(page);
            await resize(page, PHONE);
            expect((await assetsInView(page))[0], name).toBe(0);
        }
    });

    test('a sort or filter starts from the top, also when its files are there at once', async ({ page }) => {
        await fakeAssets(page);
        await openAssets(page, PHONE);
        // Visited once, so that coming back to them is instant (cached)
        await button(page, 'Images').click();
        await expect(body(page).locator('img').first()).toBeVisible();
        await button(page, 'All').click();
        await button(page, 'Size').click();
        await expect(body(page).locator('img').first()).toBeVisible();
        for (const name of ['Name', 'Size', 'Images', 'All']) {
            await body(page).evaluate(e => { e.scrollTop = e.scrollHeight / 2; });
            await settled(page);
            expect((await assetsInView(page))[0], `before ${name}`).toBeGreaterThan(30);
            await button(page, name).click();
            await settled(page);
            expect((await assetsInView(page))[0], name).toBe(0);
        }
    });

    test('a loaded gallery stays when a later refresh fails', async ({ page }) => {
        await fakeAssets(page);
        await openAssets(page, DESKTOP);
        await failRefresh(page, '/api/assets');
        await expect(page.getByText('Failed to load assets. Is the backend running?')).toHaveCount(0);
        await expect(body(page).locator('img').first()).toBeVisible();
    });

    test('a failed list says so', async ({ page }) => {
        await page.route(url => url.pathname === '/api/assets', route => route.fulfill({ status: 400, json: { error: 'no', code: 'VALIDATION_ERROR' } }));
        await page.setViewportSize(PHONE);
        await page.goto('/assets');
        await expect(page.getByText('Failed to load assets. Is the backend running?')).toBeInViewport({ ratio: 1, timeout: 20_000 });
        await expect(page.getByText('No assets found.')).toHaveCount(0);
    });
});
