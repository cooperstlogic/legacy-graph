import { test, expect, type Locator, type Page } from '@playwright/test';

// The person page by width (SPECIFICATION.md §6.5.1, docs/responsive-plan.md step 3): three
// resizable, collapsible columns on desktop; two columns and a Context drawer on tablets; one
// column with tabs on phones. Each test sets its own viewport; responsive.test.ts checks that
// nothing overflows.

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 820, height: 1180 };
const MOBILE = { width: 390, height: 844 };

/** Invented names only (CLAUDE.md rule 8). */
const seed = { parentId: '', childId: '', parentName: '', childName: '', photo: '' };

const PNG_BYTES = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

const profile = (page: Page) => page.getByRole('region', { name: 'Profile' });
const timeline = (page: Page) => page.getByRole('region', { name: 'Timeline' });
const context = (page: Page) => page.getByRole('region', { name: 'Context' });
const drawer = (page: Page) => page.getByRole('dialog', { name: 'Context' });
const contextButton = (page: Page) => page.getByRole('banner').getByRole('button', { name: 'Context', exact: true });
const tab = (scope: Page | Locator, name: string) => scope.getByRole('tab', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function open(page: Page, size: { width: number; height: number }, id = seed.parentId, name = seed.parentName) {
    await page.setViewportSize(size);
    await page.goto(`/people/${id}`);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

async function widthOf(locator: Locator): Promise<number> {
    return (await locator.boundingBox())!.width;
}

test.beforeAll(async ({ request }) => {
    await expect.poll(async () => {
        const res = await request.get('/api/system/status');
        return res.ok() ? (await res.json()).hydrationState : res.status();
    }, { message: 'backend hydrated', timeout: 60_000 }).toBe('ready');

    const suffix = Date.now().toString(36).replace(/[^a-z]/g, '');
    seed.parentName = `Leopoldine Panels${suffix}`;
    seed.childName = `Barnaby Panels${suffix}`;
    const parent = await request.post('/api/people', {
        data: {
            names: [{ first: 'Leopoldine', last: `Panels${suffix}`, primary: true }],
            sex: 'F',
            events: [{ id: `panels-birth-${suffix}`, type: 'birth', date: '1880', sort_date: '1880-01-01', description: 'Born by the lake' }],
        },
    });
    expect(parent.ok(), await parent.text()).toBeTruthy();
    seed.parentId = (await parent.json()).id;
    const child = await request.post('/api/people', {
        data: {
            names: [{ first: 'Barnaby', last: `Panels${suffix}`, primary: true }],
            sex: 'M',
            events: [],
            relationships: { parents: [{ id: seed.parentId, type: 'biological' }] },
        },
    });
    expect(child.ok(), await child.text()).toBeTruthy();
    seed.childId = (await child.json()).id;
    seed.photo = `panels-photo-${suffix}.png`;
    const upload = await request.put(`/api/people/${seed.parentId}/media`, {
        multipart: { file: { name: seed.photo, mimeType: 'image/png', buffer: PNG_BYTES } },
    });
    expect(upload.ok(), await upload.text()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
    if (seed.childId) await request.delete(`/api/people/${seed.childId}`);
    if (seed.parentId) {
        await request.delete(`/api/people/${seed.parentId}/media/${seed.photo}?permanent=true`);
        await request.delete(`/api/people/${seed.parentId}`);
    }
});

test.describe('desktop: three collapsible columns', () => {
    test('each column collapses to a strip and expands again, keeping focus', async ({ page }) => {
        await open(page, DESKTOP);
        for (const [name, region] of [['Profile', profile], ['Timeline', timeline], ['Context', context]] as const) {
            const before = await widthOf(region(page));
            await button(page, `Collapse ${name}`).click();
            await expect(region(page)).toBeHidden();
            const expand = button(page, `Expand ${name}`);
            await expect(expand).toBeFocused();
            expect(await widthOf(expand)).toBeLessThanOrEqual(40);

            await expand.press('Enter');
            await expect(button(page, `Collapse ${name}`)).toBeFocused();
            await expect.poll(async () => Math.abs(await widthOf(region(page)) - before)).toBeLessThanOrEqual(2);
        }
    });

    test('the last open column cannot be collapsed', async ({ page }) => {
        await open(page, DESKTOP);
        await button(page, 'Collapse Profile').click();
        await button(page, 'Collapse Timeline').click();
        await expect(profile(page)).toBeHidden();
        await expect(timeline(page)).toBeHidden();
        await expect(button(page, 'Collapse Context')).toBeDisabled();
        // It has the page to itself
        const main = await widthOf(page.getByRole('main'));
        expect(await widthOf(context(page))).toBeGreaterThan(main - 90);
        await button(page, 'Expand Timeline').click();
        await expect(timeline(page)).toBeVisible();
        await expect(profile(page)).toBeHidden();
    });

    test('collapsed columns and dragged sizes are kept while moving between people', async ({ page }) => {
        await open(page, DESKTOP);
        const handle = page.getByRole('separator', { name: 'Resize Profile' });
        const box = (await handle.boundingBox())!;
        const before = await widthOf(profile(page));
        await page.mouse.move(box.x + box.width / 2, box.y + 300);
        await page.mouse.down();
        await page.mouse.move(box.x + 90, box.y + 300, { steps: 5 });
        await page.mouse.up();
        const dragged = await widthOf(profile(page));
        expect(dragged).toBeGreaterThan(before + 50);
        await button(page, 'Collapse Context').click();

        await profile(page).getByRole('link', { name: seed.childName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await expect(button(page, 'Expand Context')).toBeVisible();
        await button(page, 'Expand Context').click();
        await expect.poll(async () => Math.abs(await widthOf(profile(page)) - dragged)).toBeLessThanOrEqual(2);

        // For the session only: a reload starts from the defaults
        await page.reload();
        await expect(context(page)).toBeVisible();
        await expect.poll(async () => Math.abs(await widthOf(profile(page)) - before)).toBeLessThanOrEqual(2);
    });

    test('dragging a column past its minimum collapses it', async ({ page }) => {
        await open(page, DESKTOP);
        const handle = page.getByRole('separator', { name: 'Resize Profile' });
        const box = (await handle.boundingBox())!;
        const left = (await profile(page).boundingBox())!.x;
        await page.mouse.move(box.x + box.width / 2, box.y + 300);
        await page.mouse.down();
        await page.mouse.move(left + 20, box.y + 300, { steps: 8 });
        await page.mouse.up();
        await expect(button(page, 'Expand Profile')).toBeVisible();
        await expect(profile(page)).toBeHidden();
        await button(page, 'Expand Profile').click();
        await expect.poll(() => widthOf(profile(page))).toBeGreaterThan(150);
    });

    test('a strip keeps its width when the window is resized', async ({ page }) => {
        await open(page, DESKTOP);
        await button(page, 'Collapse Profile').click();
        await page.setViewportSize({ width: 1920, height: 1000 });
        await expect.poll(() => widthOf(button(page, 'Expand Profile'))).toBeLessThanOrEqual(40);
        await expect(profile(page)).toBeHidden();
    });

    test('text typed in the notebook survives a collapse', async ({ page }) => {
        await open(page, DESKTOP);
        await tab(page, 'Notebook').click();
        await button(page, 'Edit').click();
        await page.locator('[contenteditable="true"]').first().click();
        await page.keyboard.type('Typed before collapsing');
        await button(page, 'Collapse Context').click();
        await button(page, 'Expand Context').click();
        await expect(page.locator('[contenteditable="true"]')).toContainText('Typed before collapsing');
    });
});

test.describe('tablet: two columns and a Context drawer', () => {
    test('the Context button opens a drawer that closes and returns focus', async ({ page }) => {
        await open(page, TABLET);
        await expect(profile(page)).toBeVisible();
        await expect(timeline(page).getByText('Born by the lake')).toBeVisible();
        await expect(page.getByRole('separator')).toHaveCount(0);
        await expect(page.getByRole('tab')).toHaveCount(0);

        await contextButton(page).click();
        await expect(tab(drawer(page), 'Assets')).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('Escape');
        await expect(drawer(page)).toBeHidden();
        await expect(contextButton(page)).toBeFocused();

        // The tab is kept
        await contextButton(page).click();
        await tab(drawer(page), 'History').click();
        await drawer(page).getByRole('button', { name: 'Close' }).click();
        await contextButton(page).click();
        await expect(tab(drawer(page), 'History')).toHaveAttribute('aria-selected', 'true');
    });

    test('a photo opened from the drawer is usable, and Escape closes only the photo', async ({ page }) => {
        await open(page, TABLET);
        await contextButton(page).click();
        // Upload from inside the drawer, too (its file input is outside)
        const chooser = page.waitForEvent('filechooser');
        await drawer(page).getByRole('button', { name: 'Browse files' }).click();
        await chooser;
        await expect(drawer(page)).toBeVisible();

        await drawer(page).getByTitle('View full size').click();
        const crop = page.getByRole('button', { name: 'Crop avatar' });
        await expect(crop).toBeVisible();
        await crop.click({ trial: true });

        await page.keyboard.press('Escape');
        await expect(crop).toBeHidden();
        await expect(drawer(page)).toBeVisible();
    });

    test('text typed just before the drawer closes is kept and can be saved', async ({ page, request }) => {
        await open(page, TABLET, seed.childId, seed.childName);
        await contextButton(page).click();
        await tab(drawer(page), 'Notebook').click();
        await drawer(page).getByRole('button', { name: 'Edit' }).click();
        await drawer(page).locator('[contenteditable="true"]').first().click();
        await page.keyboard.type('Typed just before closing');
        await drawer(page).getByRole('button', { name: 'Close' }).click();
        await expect(drawer(page)).toBeHidden();

        await contextButton(page).click();
        await expect(drawer(page).locator('[contenteditable="true"]')).toContainText('Typed just before closing');
        await drawer(page).getByRole('button', { name: 'Save' }).click();
        await expect.poll(async () => (await (await request.get(`/api/people/${seed.childId}`)).json()).scrapbook_md)
            .toContain('Typed just before closing');
    });

    test('uploading a photo from the profile works with the drawer closed', async ({ page }) => {
        await open(page, TABLET, seed.childId, seed.childName);
        const chooser = page.waitForEvent('filechooser');
        await page.getByTitle('Upload a photo').click();
        await chooser;
    });
});

test.describe('phone: one column with tabs', () => {
    test('shows one pane at a time', async ({ page }) => {
        await open(page, MOBILE);
        await expect(page.getByRole('tab')).toHaveText(['Profile', 'Timeline', 'Media', 'Notebook', 'More']);
        await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('link', { name: seed.childName })).toBeVisible();
        await expect(page.getByText('Born by the lake')).toHaveCount(0);

        await tab(page, 'Timeline').click();
        await expect(page.getByText('Born by the lake')).toBeVisible();
        await tab(page, 'Media').click();
        await expect(button(page, 'Browse files')).toBeVisible();
        await tab(page, 'Notebook').click();
        await expect(button(page, 'Edit')).toBeVisible();

        await tab(page, 'More').click();
        await expect(tab(page, 'GEDCOM')).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByText('No GEDCOM data available')).toBeVisible();
        await tab(page, 'History').click();
        await expect(page.getByText('No GEDCOM data available')).toHaveCount(0);
        await expect(tab(page, 'More')).toHaveAttribute('aria-selected', 'true');
    });

    test('tab lists scroll sideways inside themselves', async ({ page }) => {
        await open(page, { width: 260, height: 844 });
        // The font swap widens the tabs
        await page.evaluate(async () => { await document.fonts.ready; });
        const list = page.getByRole('tablist');
        await expect(list).toHaveAttribute('data-scroll-x', /.*/);
        expect(await list.evaluate(e => e.scrollWidth > e.clientWidth)).toBe(true);
        expect(await list.evaluate(e => e.scrollHeight <= e.clientHeight)).toBe(true);
        await tab(page, 'More').click();
        await expect(tab(page, 'More')).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test('a relative opens on their Profile, from the top', async ({ page }) => {
        await open(page, { width: 390, height: 400 });
        await page.getByRole('link', { name: seed.childName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await page.getByRole('link', { name: seed.parentName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.parentName })).toBeVisible();
        await expect(page.getByTitle('Click to edit name')).toBeInViewport();

        await tab(page, 'Media').click();
        await page.goBack();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'true');
    });

    test('turning the phone keeps the open pane and the text being typed', async ({ page }) => {
        await open(page, MOBILE);
        await tab(page, 'Notebook').click();
        await button(page, 'Edit').click();
        await page.locator('[contenteditable="true"]').first().click();
        // Turned at once: the editor's onChange is debounced, so the page hasn't got the text yet
        await page.keyboard.type('Typed on the phone');

        // 844 px wide is a tablet: the drawer is open on the same tab
        await page.setViewportSize({ width: MOBILE.height, height: MOBILE.width });
        await expect(tab(drawer(page), 'Notebook')).toHaveAttribute('aria-selected', 'true');
        await expect(drawer(page).locator('[contenteditable="true"]')).toContainText('Typed on the phone');

        await page.setViewportSize(MOBILE);
        await expect(tab(page, 'Notebook')).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('[contenteditable="true"]')).toContainText('Typed on the phone');
    });
});
