import { test, expect, type Page } from '@playwright/test';
import { PERSON_ID, STORY, fakePages, still } from './fakePages';

// The width of every page's content on wide screens (SPECIFICATION.md §6.2.2 Content width), and
// where its scrollbar is. API responses are faked. The scrollbars take space here, as they do on
// Windows and Linux: Playwright hides them otherwise.

const PAGES: Array<{ name: string; path: string; width: 720 | 1400 | 'full'; ready: (page: Page) => Promise<void> }> = [
    { name: 'Graph', path: '/', width: 'full', ready: page => expect(page.getByTitle('Fan Chart')).toBeVisible() },
    { name: 'Map', path: '/map', width: 'full', ready: page => expect(page.getByTestId('time-slider')).toBeVisible() },
    { name: 'People', path: '/people', width: 1400, ready: page => expect(page.getByRole('link', { name: 'Listed Person1', exact: true })).toBeVisible() },
    { name: 'Person', path: `/people/${PERSON_ID}`, width: 'full', ready: page => expect(page.getByRole('heading', { level: 1, name: 'Ottilie Dialogue' })).toBeVisible() },
    { name: 'Stories', path: '/stories', width: 720, ready: page => expect(page.getByText('The mill story, part 0')).toBeVisible() },
    { name: 'Story reader', path: `/stories/${STORY.id}`, width: 720, ready: page => expect(page.getByText('Line 0')).toBeVisible() },
    { name: 'Story editor', path: `/stories/${STORY.id}?mode=edit`, width: 720, ready: page => expect(page.getByText('Line 0')).toBeVisible() },
    { name: 'Assets', path: '/assets', width: 'full', ready: page => expect(page.locator('img[src^="/assets/"]').first()).toBeVisible() },
    { name: 'Search', path: '/search?q=Found', width: 720, ready: page => expect(page.getByText('Found Person0', { exact: false }).first()).toBeVisible() },
    { name: 'Settings', path: '/settings', width: 720, ready: page => expect(page.getByText('History Log').first()).toBeVisible() },
];

test('every page has its width, in the middle, with the scrollbar at the edge of the window', async ({ browser, baseURL }) => {
    const own = await browser.browserType().launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
    try {
        const page = await own.newPage({ baseURL });
        await fakePages(page);
        for (const { name, path, width, ready } of PAGES) {
            await page.setViewportSize({ width: 1280, height: 800 });
            await page.goto(path);
            await ready(page);
            for (const viewport of [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }, { width: 2560, height: 1440 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
                const what = `${name} at ${viewport.width}`;
                await page.setViewportSize(viewport);
                await still(page);
                const got = await page.evaluate(() => {
                    const body = document.querySelector('[data-testid="page-body"]')!;
                    const column = body.querySelector('[data-testid="page-body-column"]');
                    // The page's own scroller, or the one in it that holds the column
                    let scroller: Element | null = column;
                    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
                    scroller ??= body;
                    const [s, c, b] = [scroller, column ?? body, body].map(e => e.getBoundingClientRect());
                    const style = getComputedStyle(scroller);
                    return {
                        column: column ? c.width : null,
                        room: scroller.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
                        left: c.left - s.left - parseFloat(style.paddingLeft), right: s.left + scroller.clientWidth - parseFloat(style.paddingRight) - c.right,
                        scrollerAtEdge: Math.abs(s.right - innerWidth) < 1 && Math.abs(s.right - b.right) < 1,
                        sideways: document.documentElement.scrollWidth - innerWidth,
                    };
                });
                expect(got.sideways, what).toBeLessThanOrEqual(0);
                expect(got.scrollerAtEdge, `${what}: the scroller reaches the window's edge`).toBe(true);
                if (width === 'full') { expect(got.column, what).toBeNull(); continue; }
                expect(got.column, what).toBeCloseTo(Math.min(width, got.room), 0);
                expect(Math.abs(got.left - got.right), `${what}: centered`).toBeLessThanOrEqual(1);
            }
        }
    } finally {
        await own.close();
    }
});

test("People: the pager lines up with the list, and the headings with the rows' columns", async ({ page }) => {
    await fakePages(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/people');
    await expect(page.getByRole('link', { name: 'Listed Person1', exact: true })).toBeVisible();
    const left = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!.x;
    const [list, pager] = [page.getByTestId('page-body-column').first(), page.getByTestId('page-body-column').last()];
    // (the list's scroller keeps room for its scrollbar, which this browser hides)
    expect(Math.abs(await left(list) - await left(pager))).toBeLessThanOrEqual(10);
    expect(Math.abs(await left(page.getByRole('button', { name: 'Name', exact: true })) - await left(page.getByRole('link', { name: 'Listed Person1', exact: true })))).toBeLessThanOrEqual(1);
});
