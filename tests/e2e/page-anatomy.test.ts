import { test, expect, type Page } from '@playwright/test';

// Page anatomy (SPECIFICATION.md §6.2.2, docs/responsive-plan.md step 2b): every page renders
// through PageShell, which owns the top bar's content: the back link, the title (the page's
// one h1), the toolbar (inline in the top bar from md up, a row of its own below it on
// phones), the primary action (icon-only on phones) and the secondary actions (a "⋯" menu on
// phones). Each test sets its own viewport; responsive.test.ts checks the layouts themselves.

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 820, height: 1180 };
const MOBILE = { width: 390, height: 844 };
const WIDTHS = { desktop: DESKTOP, tablet: TABLET, mobile: MOBILE } as const;

const topBar = (page: Page) => page.getByRole('banner');
/** The phone's toolbar row below the top bar. */
const toolbarRow = (page: Page) => page.getByTestId('page-toolbar');
const moreActions = (page: Page) => topBar(page).getByRole('button', { name: 'More actions' });

/** Invented names only (CLAUDE.md rule 8). */
const seed = { personId: '', personName: '', storyId: '', storyTitle: '' };

test.beforeAll(async ({ request }) => {
    await expect.poll(async () => {
        const res = await request.get('/api/system/status');
        return res.ok() ? (await res.json()).hydrationState : res.status();
    }, { message: 'backend hydrated', timeout: 60_000 }).toBe('ready');

    const suffix = Date.now().toString(36).replace(/[^a-z]/g, '');
    seed.personName = `Ottoline Anatomy${suffix}`;
    const person = await request.post('/api/people', {
        data: { names: [{ first: 'Ottoline', last: `Anatomy${suffix}`, primary: true }], sex: 'F', events: [] },
    });
    expect(person.ok(), await person.text()).toBeTruthy();
    seed.personId = (await person.json()).id;

    seed.storyTitle = `Anatomy story ${suffix}`;
    const story = await request.post('/api/stories', {
        data: { title: seed.storyTitle, date: '1950', content: 'A synthetic story about the orchard.' },
    });
    expect(story.ok(), await story.text()).toBeTruthy();
    seed.storyId = (await story.json()).id;
});

test.afterAll(async ({ request }) => {
    if (seed.storyId) await request.delete(`/api/stories/${seed.storyId}`);
    if (seed.personId) await request.delete(`/api/people/${seed.personId}`);
});

async function open(page: Page, size: { width: number; height: number }, path: string) {
    await page.setViewportSize(size);
    await page.goto(path);
    await expect(topBar(page)).toBeVisible();
}

/** The page has exactly one h1, in the top bar, with this text. */
async function expectTitle(page: Page, title: string) {
    await expect(topBar(page).getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
}

test.describe('Page anatomy: titles', () => {
    const PAGES: Array<[string, string]> = [
        ['/', 'Graph'],
        ['/map', 'Map'],
        ['/people', 'People'],
        ['/stories', 'Stories'],
        ['/assets', 'Assets'],
        ['/search?q=anatomy', 'Search'],
        ['/settings', 'Settings'],
    ];
    for (const [path, title] of PAGES) {
        test(`${title}: the title is the page's only h1, in the top bar`, async ({ page }) => {
            await open(page, DESKTOP, path);
            await expectTitle(page, title);
        });
    }

    test('an unknown route still has the top bar, with its own title', async ({ page }) => {
        await open(page, MOBILE, '/no-such-page');
        await expectTitle(page, 'Page not found');
        await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
    });
});

test.describe('Page anatomy: toolbar', () => {
    for (const [name, size] of Object.entries(WIDTHS)) {
        test(`Stories: search, sorts and the primary action (${name})`, async ({ page }) => {
            await open(page, size, '/stories');
            const search = page.getByPlaceholder('Search or @mention…');
            const sortByTitle = page.getByRole('button', { name: 'A–Z' });
            const newStory = page.getByRole('button', { name: 'New Story', exact: true });

            await expect(newStory).toBeVisible();
            expect(await topBar(page).getByRole('button', { name: 'New Story', exact: true }).count()).toBe(1);

            if (name === 'mobile') {
                // Icon-only on phones, named for screen readers
                await expect(newStory).not.toContainText('New Story');
                // The toolbar is a row of its own: search at full width, then a chip row that
                // scrolls sideways inside itself
                await expect(topBar(page).getByPlaceholder('Search or @mention…')).toHaveCount(0);
                await expect(toolbarRow(page).getByPlaceholder('Search or @mention…')).toBeVisible();
                const row = (await toolbarRow(page).boundingBox())!;
                const field = (await search.boundingBox())!;
                expect(field.width).toBeGreaterThan(row.width * 0.8);
                const chips = toolbarRow(page).locator('[data-scroll-x]');
                await expect(chips.getByRole('button', { name: 'A–Z' })).toBeVisible();
                expect(await chips.evaluate(e => getComputedStyle(e).overflowX)).toBe('auto');
            } else {
                await expect(newStory).toContainText('New Story');
                await expect(toolbarRow(page)).toHaveCount(0);
                await expect(topBar(page).getByPlaceholder('Search or @mention…')).toBeVisible();
                await expect(topBar(page).getByRole('button', { name: 'A–Z' })).toBeVisible();
            }

            // The toolbar still works wherever it is
            await sortByTitle.click();
            await expect(sortByTitle).toHaveClass(/bg-primary/);
        });
    }

    test('People: search in the toolbar, New Person as the primary action', async ({ page }) => {
        await open(page, DESKTOP, '/people');
        await expect(topBar(page).getByPlaceholder('Search all people…')).toBeVisible();
        await expect(topBar(page).getByRole('button', { name: 'New Person' })).toBeVisible();
    });

    test('Assets: filters in the toolbar, Upload as the primary action', async ({ page }) => {
        await open(page, MOBILE, '/assets');
        await expect(topBar(page).getByRole('button', { name: 'Upload', exact: true })).toBeInViewport({ ratio: 1 });
        await expect(toolbarRow(page).locator('[data-scroll-x]').getByRole('button', { name: 'Images' })).toBeAttached();
    });

    test('Search: the search field is the toolbar', async ({ page }) => {
        await open(page, DESKTOP, '/search?q=anatomy');
        await expect(topBar(page).getByPlaceholder('Search people, stories, places…')).toHaveValue('anatomy');
    });

    test('Graph and Map: their controls are the toolbar', async ({ page }) => {
        await open(page, DESKTOP, '/');
        await expect(topBar(page).getByRole('button', { name: 'Fan Chart' })).toBeVisible();
        await open(page, DESKTOP, '/map');
        await expect(topBar(page).getByRole('button', { name: 'Everyone' })).toBeVisible();
    });

    test('Graph on a phone: Find person is the full-width search, and its results can be picked', async ({ page }) => {
        await page.addInitScript(() => localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode: 'force' })));
        await open(page, MOBILE, '/');
        const find = page.getByTestId('page-toolbar').getByPlaceholder('Find person…');
        await expect(find).toBeVisible();
        // In the search row, not at the end of the sideways-scrolling chip row
        await expect(page.locator('[data-scroll-x]').getByPlaceholder('Find person…')).toHaveCount(0);
        await find.fill('a');
        const result = page.getByTestId('find-person-results').getByRole('button').first();
        await expect(result).toBeVisible();
        // Not clipped: what is drawn at the result's centre is the result
        const hit = await result.evaluate((el) => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
        });
        expect(hit).toBe(true);
    });

    for (const [name, size] of [['desktop', DESKTOP], ['tablet', TABLET]] as const) {
        test(`Graph: the mode buttons stay put when the mode changes (${name})`, async ({ page }) => {
            await page.addInitScript(() => localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode: 'force' })));
            await open(page, size, '/');
            // Force mode has the Find person field; the other modes don't
            await expect(topBar(page).getByPlaceholder('Find person…')).toBeVisible();
            // A web font swapping in between the two measurements would move the buttons
            await page.evaluate(() => document.fonts.ready);
            const pedigree = topBar(page).getByRole('button', { name: 'Pedigree' });
            const before = (await pedigree.boundingBox())!;
            await topBar(page).getByRole('button', { name: 'Fan Chart' }).click();
            await expect(topBar(page).getByPlaceholder('Find person…')).toHaveCount(0);
            const after = (await pedigree.boundingBox())!;
            expect({ x: after.x, y: after.y }).toEqual({ x: before.x, y: before.y });
        });
    }
});

test.describe('Page anatomy: story reader and editor', () => {
    for (const [name, size] of Object.entries(WIDTHS)) {
        test(`reader: back link, title, Edit Story, Delete (${name})`, async ({ page }) => {
            await open(page, size, `/stories/${seed.storyId}`);
            await expectTitle(page, seed.storyTitle);
            // No second breadcrumb bar under the top bar
            await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
            await expect(topBar(page).getByRole('button', { name: 'Edit Story', exact: true })).toBeVisible();

            if (name === 'mobile') {
                await expect(topBar(page).getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
                await moreActions(page).click();
                await page.getByRole('menuitem', { name: 'Delete' }).click();
            } else {
                await expect(moreActions(page)).toHaveCount(0);
                await topBar(page).getByRole('button', { name: 'Delete', exact: true }).click();
            }
            const confirm = page.getByRole('dialog');
            await expect(confirm).toContainText('Delete');
            await confirm.getByRole('button', { name: 'Cancel' }).click();
            await expect(confirm).toHaveCount(0);
            // Focus goes back to what opened the dialog (the menu's button on phones), not <body>
            await expect(name === 'mobile'
                ? moreActions(page)
                : topBar(page).getByRole('button', { name: 'Delete', exact: true })).toBeFocused();

            await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
            await expect(page).toHaveURL(/\/stories$/);
            await expectTitle(page, 'Stories');
        });

        test(`editor: Save is the primary action, Discard a secondary one (${name})`, async ({ page }) => {
            await open(page, size, `/stories/${seed.storyId}?mode=edit`);
            await expect(page.getByPlaceholder('Story title…')).toHaveValue(seed.storyTitle);
            await expectTitle(page, seed.storyTitle);
            // On phones Save and Discard are in the footer that stays in view (§6.9.3)
            const actions = name === 'mobile' ? page.getByTestId('page-footer') : topBar(page);
            await expect(actions.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
            await expect(page.getByText('Saved', { exact: true })).toBeVisible();

            if (name === 'mobile') {
                await moreActions(page).click();
                await expect(page.getByRole('menuitem')).toHaveText(['Delete']);
                await page.keyboard.press('Escape');
            }
            await actions.getByRole('button', { name: 'Discard', exact: true }).click();
            const confirm = page.getByRole('dialog', { name: 'Discard changes?' });
            await expect(confirm).toBeVisible();
            await confirm.getByRole('button', { name: 'Keep editing' }).click();
            await expect(confirm).toHaveCount(0);
            await expect(actions.getByRole('button', { name: 'Discard', exact: true })).toBeFocused();
            // The story is untouched
            await expect(page.getByPlaceholder('Story title…')).toHaveValue(seed.storyTitle);
        });
    }

    test('the reader keeps its reading width on wide screens', async ({ page }) => {
        await open(page, { width: 1920, height: 1080 }, `/stories/${seed.storyId}`);
        const column = page.getByTestId('page-body-column');
        const box = (await column.boundingBox())!;
        expect(box.width).toBeLessThanOrEqual(720);
        const body = (await page.getByTestId('page-body').boundingBox())!;
        // Centred in the body
        expect(Math.abs((box.x - body.x) - (body.x + body.width - (box.x + box.width)))).toBeLessThanOrEqual(2);
    });
});

test.describe('Page anatomy: person detail', () => {
    test('back link, the name as the title, Add Event as the primary action', async ({ page }) => {
        await open(page, DESKTOP, `/people/${seed.personId}`);
        await expectTitle(page, seed.personName);
        await topBar(page).getByRole('button', { name: 'Add Event', exact: true }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);

        await topBar(page).getByRole('link', { name: 'Back to People' }).click();
        await expect(page).toHaveURL(/\/people$/);
        await expectTitle(page, 'People');
    });

    test('phone: Add Event in the top bar, Write a story in the "⋯" menu', async ({ page }) => {
        await open(page, MOBILE, `/people/${seed.personId}`);
        await expectTitle(page, seed.personName);
        await expect(topBar(page).getByRole('button', { name: 'Add Event', exact: true })).toBeVisible();
        await moreActions(page).click();
        await page.getByRole('menuitem', { name: 'Write a story' }).click();
        await expect(page).toHaveURL(new RegExp(`/stories/new\\?person=${seed.personId}$`));
    });
});

test.describe('Page anatomy: focus after a dialog', () => {
    test('a dialog a palette command opens returns focus to what opened the palette', async ({ page }) => {
        await open(page, DESKTOP, '/people');
        const searchButton = topBar(page).getByRole('button', { name: 'Search', exact: true });
        await searchButton.click();
        await page.getByRole('group', { name: 'Actions' }).getByRole('option', { name: 'Create Person', exact: true }).click();
        // Waits for the palette to finish closing: the dialog opens once it has
        const dialog = page.getByRole('dialog');
        await expect(dialog).toHaveAccessibleName('Create Person');
        await expect(dialog.getByRole('textbox').first()).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(searchButton).toBeFocused();
    });

    test('a dialog that navigates leaves focus to the new page, not on its opener', async ({ page }) => {
        await open(page, DESKTOP, '/people');
        const searchButton = topBar(page).getByRole('button', { name: 'Search', exact: true });
        await searchButton.click();
        await page.getByRole('combobox').fill(seed.personName);
        await page.getByRole('option', { name: new RegExp(seed.personName) }).first().click();
        await expect(page).toHaveURL(new RegExp(`/people/${seed.personId}$`));
        await expectTitle(page, seed.personName);
        // Once the palette has finished closing, focus has settled: still on <body>
        await expect(page.getByRole('dialog')).toHaveCount(0);
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    });

    test('a confirmation that leaves the page after a slow request does not focus its opener', async ({ page }) => {
        await open(page, DESKTOP, `/stories/${seed.storyId}?mode=edit`);
        const title = page.getByPlaceholder('Story title…');
        await expect(title).toHaveValue(seed.storyTitle);
        await title.fill(`${seed.storyTitle} (edited)`);
        // The revert takes longer than the dialog's exit, so it closes before the page changes
        await page.route('**/api/stories/*', async (route) => {
            if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 1000));
            await route.continue();
        });
        const peopleLink = page.getByRole('navigation').getByRole('link', { name: 'People', exact: true });
        await peopleLink.click();
        const confirm = page.getByRole('dialog', { name: 'Discard changes?' });
        await confirm.getByRole('button', { name: 'Discard', exact: true }).click();
        await expect(confirm).toHaveCount(0);
        await expect(page).toHaveURL(/\/people$/);
        await expectTitle(page, 'People');
        expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
        await page.unroute('**/api/stories/*');
        // The revert put the story back
        await page.goto(`/stories/${seed.storyId}`);
        await expectTitle(page, seed.storyTitle);
    });
});
