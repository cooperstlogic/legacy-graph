import { test, expect, type Page } from '@playwright/test';
import { AUTH_E2E_USER } from './authFixture';
import { AUTH_BASE, signInAs } from './authSession';

// The app shell (SPECIFICATION.md §6.2.2): the frame, the navigation in its three forms, the
// top bar's search button, the palette hotkeys (§6.4), the status indicator, the Settings
// entry's branch, toasts, and Sign out in Settings → Account (§6.8.2). Each test sets its
// own viewport; the page layouts themselves are checked by responsive.test.ts.

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 820, height: 1180 };
const MOBILE = { width: 390, height: 844 };
const WIDTHS = { desktop: DESKTOP, tablet: TABLET, mobile: MOBILE } as const;

const NAV_LABELS = ['Graph', 'Map', 'People', 'Stories', 'Assets'];

const mainNav = (page: Page) => page.getByRole('navigation', { name: 'Main' });
const menuButton = (page: Page) => page.getByRole('button', { name: 'Open navigation' });
const drawer = (page: Page) => page.getByRole('dialog', { name: 'Navigation' });
const topBar = (page: Page) => page.getByRole('banner');
const palette = (page: Page) => page.getByRole('dialog', { name: 'Search' }).getByRole('combobox');

/** The Settings link, whose name gains "(uncommitted changes)" while the repository is dirty. */
const settingsLink = (page: Page) => mainNav(page).getByRole('link', { name: /^Settings/ });

/** The branch as the navigation shows it: "HEAD" when detached, at most 16 characters. */
function branchLabel(branch: string | null): string {
    if (branch === null) return 'HEAD';
    return branch.length > 16 ? `${branch.slice(0, 15)}…` : branch;
}

async function open(page: Page, size: { width: number; height: number }, path: string) {
    await page.setViewportSize(size);
    await page.goto(path);
    await expect(topBar(page)).toBeVisible();
}

test.describe('App shell: frame', () => {
    for (const [name, size] of Object.entries(WIDTHS)) {
        test(`fills the dynamic viewport and clips instead of hiding overflow (${name})`, async ({ page }) => {
            await open(page, size, '/settings');
            await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);

            const frame = page.getByTestId('app-frame');
            const style = await frame.evaluate(e => {
                const s = getComputedStyle(e);
                return { overflowX: s.overflowX, overflowY: s.overflowY, height: e.getBoundingClientRect().height };
            });
            expect(style).toEqual({ overflowX: 'clip', overflowY: 'clip', height: size.height });
            const main = await page.locator('main').evaluate(e => [getComputedStyle(e).overflowX, getComputedStyle(e).overflowY]);
            expect(main).toEqual(['clip', 'clip']);
        });
    }
});

test.describe('App shell: navigation', () => {
    test('desktop: a labelled rail that collapses to icons, remembered across reloads', async ({ page }) => {
        await open(page, DESKTOP, '/settings');
        const nav = mainNav(page);
        await expect(nav).toBeVisible();
        await expect(menuButton(page)).toHaveCount(0);

        for (const label of NAV_LABELS) {
            await expect(nav.getByRole('link', { name: label, exact: true })).toContainText(label);
        }
        await expect(settingsLink(page)).toContainText('Settings');
        await expect(nav.getByRole('button', { name: 'Search', exact: true })).toContainText('Search');

        const collapse = nav.getByRole('button', { name: 'Collapse navigation' });
        await expect(collapse).toHaveAttribute('aria-expanded', 'true');
        await collapse.click();
        const people = nav.getByRole('link', { name: 'People', exact: true });
        await expect(people).toBeVisible();
        await expect(people).not.toContainText('People');
        expect((await nav.boundingBox())!.width).toBeLessThanOrEqual(64);

        // The collapsed rail has the tablet's tooltips
        await people.hover();
        await expect(page.getByRole('tooltip', { name: 'People' })).toBeVisible();

        await page.reload();
        const expand = mainNav(page).getByRole('button', { name: 'Expand navigation' });
        await expect(expand).toHaveAttribute('aria-expanded', 'false');
        await expect(mainNav(page).getByRole('link', { name: 'People', exact: true })).not.toContainText('People');

        await expand.click();
        await expect(mainNav(page).getByRole('link', { name: 'People', exact: true })).toContainText('People');
    });

    test('tablet: an icon rail with tooltips, named links and no collapse toggle', async ({ page }) => {
        await open(page, TABLET, '/settings');
        const nav = mainNav(page);
        await expect(nav).toBeVisible();
        expect((await nav.boundingBox())!.width).toBeLessThanOrEqual(64);
        await expect(menuButton(page)).toHaveCount(0);
        await expect(nav.getByRole('button', { name: /(Collapse|Expand) navigation/ })).toHaveCount(0);

        for (const label of NAV_LABELS) {
            const link = nav.getByRole('link', { name: label, exact: true });
            await expect(link).toBeVisible();
            await expect(link).not.toContainText(label);
        }

        // Tooltips show on focus as well as on hover
        await nav.getByRole('link', { name: 'Stories', exact: true }).focus();
        await expect(page.getByRole('tooltip', { name: 'Stories' })).toBeVisible();
    });

    test('mobile: the menu button opens a labelled drawer that closes on Escape, the backdrop and navigation', async ({ page }) => {
        await open(page, MOBILE, '/settings');
        await expect(mainNav(page)).toHaveCount(0);
        const menu = menuButton(page);
        await expect(menu).toBeVisible();
        await expect(menu).toHaveAttribute('aria-expanded', 'false');

        // Escape closes it and returns focus to the menu button
        await menu.click();
        await expect(drawer(page)).toBeVisible();
        // (While the drawer is open the page behind it, menu button included, is hidden from
        // assistive technology, so its aria-expanded is checked once closed.)
        const nav = drawer(page).getByRole('navigation', { name: 'Main' });
        for (const label of NAV_LABELS) {
            await expect(nav.getByRole('link', { name: label, exact: true })).toContainText(label);
        }
        await expect(nav.getByRole('link', { name: /^Settings/ })).toContainText('Settings');
        await expect(drawer(page).getByRole('switch', { name: 'Dark mode' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(drawer(page)).toHaveCount(0);
        await expect(menu).toBeFocused();
        await expect(menu).toHaveAttribute('aria-expanded', 'false');

        // The backdrop (beside the drawer) closes it
        await menu.click();
        await expect(drawer(page)).toBeVisible();
        const box = (await drawer(page).boundingBox())!;
        expect(box.x + box.width).toBeLessThan(MOBILE.width - 40);
        await page.mouse.click(MOBILE.width - 20, MOBILE.height / 2);
        await expect(drawer(page)).toHaveCount(0);
        await expect(menu).toBeFocused();

        // Navigating closes it
        await menu.click();
        await drawer(page).getByRole('link', { name: 'People', exact: true }).click();
        await expect(page).toHaveURL(/\/people$/);
        await expect(drawer(page)).toHaveCount(0);
        await expect(menu).toBeFocused();

        // Search closes it and opens the palette
        await menu.click();
        await drawer(page).getByRole('button', { name: 'Search', exact: true }).click();
        await expect(palette(page)).toBeVisible();
        await expect(drawer(page)).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    test('mobile: the drawer\'s Theme switch toggles dark mode', async ({ page }) => {
        await open(page, MOBILE, '/settings');
        const isDark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
        const dark = await isDark();

        await menuButton(page).click();
        const toggle = drawer(page).getByRole('switch', { name: 'Dark mode' });
        await expect(toggle).toHaveAttribute('aria-checked', String(dark));
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-checked', String(!dark));
        expect(await isDark()).toBe(!dark);
        // The drawer stays open: the switch is not navigation
        await expect(drawer(page)).toBeVisible();
    });

    test('widening the window past md closes the drawer, and it stays closed back at phone width', async ({ page }) => {
        await open(page, MOBILE, '/settings');
        await menuButton(page).click();
        await expect(drawer(page)).toBeVisible();

        await page.setViewportSize(TABLET);
        await expect(drawer(page)).toHaveCount(0);
        await expect(mainNav(page)).toBeVisible();

        await page.setViewportSize(MOBILE);
        await expect(drawer(page)).toHaveCount(0);
        // No backdrop left over the page: the menu button takes a click
        await menuButton(page).click({ trial: true });
        await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
    });

    test('with a larger default font size the navigation switches where the CSS does', async ({ page }) => {
        // Tailwind's md and xl are 48rem and 80rem: at a 20 px default font size, 960 and 1600 px
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Page.setFontSizes', { fontSizes: { standard: 20 } });
        const logo = topBar(page).getByRole('img', { name: 'LegacyGraph' });   // hidden below md

        await open(page, { width: 900, height: 900 }, '/settings');
        await expect(menuButton(page)).toBeVisible();
        await expect(logo).toBeHidden();

        await page.setViewportSize({ width: 1400, height: 900 });
        await expect(menuButton(page)).toHaveCount(0);
        await expect(logo).toBeVisible();
        // Tablet (below xl): the icon rail, no labels
        await expect(mainNav(page).getByRole('link', { name: 'People', exact: true })).not.toContainText('People');
    });

    test('the window crossing a breakpoint swaps the navigation\'s form', async ({ page }) => {
        await open(page, DESKTOP, '/settings');
        await expect(mainNav(page).getByRole('link', { name: 'People', exact: true })).toContainText('People');
        await page.setViewportSize(TABLET);
        await expect(mainNav(page).getByRole('link', { name: 'People', exact: true })).not.toContainText('People');
        await page.setViewportSize(MOBILE);
        await expect(mainNav(page)).toHaveCount(0);
        await expect(menuButton(page)).toBeVisible();
    });
});

test.describe('App shell: status and Settings entry', () => {
    test('desktop: the status indicator shows the state and the people count; Settings shows the branch', async ({ page, request }) => {
        await open(page, DESKTOP, '/settings');
        const { totalPeople } = await (await request.get('/api/stats')).json() as { totalPeople: number };
        const status = mainNav(page).getByRole('status');
        await expect(status).toContainText(`${totalPeople.toLocaleString('en-US')} ${totalPeople === 1 ? 'person' : 'people'}`);
        await expect(status.getByRole('img', { name: 'Ready' })).toBeVisible();

        const git = await (await request.get('/api/system/git-status')).json() as { branch: string | null };
        await expect(settingsLink(page)).toContainText(branchLabel(git.branch));
    });

    test('the people count follows a write made in the app', async ({ page, request }) => {
        await open(page, DESKTOP, '/settings');
        const status = mainNav(page).getByRole('status');
        const people = async () => (await (await request.get('/api/stats')).json() as { totalPeople: number }).totalPeople;
        const shown = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;
        const before = await people();
        await expect(status).toContainText(shown(before));

        // Added elsewhere (here, through the API): the page doesn't know until it writes something
        const res = await request.post('/api/people', {
            data: { names: [{ first: 'Ottoline', last: `Shellcount${Date.now().toString(36).replace(/\d/g, '')}`, primary: true }], sex: 'F' },
        });
        expect(res.ok(), await res.text()).toBeTruthy();
        const { id } = await res.json() as { id: string };
        try {
            // Commit Now, a write that leaves the people as they are, refreshes the count
            await page.getByRole('button', { name: 'Commit Now' }).click();
            await expect(status).toContainText(shown(before + 1));
        } finally {
            await request.delete(`/api/people/${id}`);
        }
    });

    test('the status indicator turns red when the server stops answering, and back when it returns', async ({ page }) => {
        // The status is polled every 30 s once ready: the test drives the clock
        await page.clock.install();
        await open(page, DESKTOP, '/settings');
        const status = mainNav(page).getByRole('status');
        await expect(status.getByRole('img', { name: 'Ready' })).toBeVisible();

        // Each failed request schedules the query's next retry (1 s, 2 s, 4 s) only once it has
        // failed, so time is moved on in steps until the state shows
        const stepUntil = (text: string) => expect.poll(async () => {
            await page.clock.runFor(5_000);
            return status.textContent();
        }, { timeout: 30_000 }).toContain(text);

        await page.route('**/api/system/status', route => route.abort('connectionrefused'));
        await stepUntil('Offline');
        await expect(status.locator('[data-state="error"]')).toBeVisible();

        await page.unroute('**/api/system/status');
        await stepUntil('people');
        await expect(status.getByRole('img', { name: 'Ready' })).toBeVisible();
    });

    test('tablet: the status indicator is a dot whose name and tooltip give the state and count', async ({ page, request }) => {
        await open(page, TABLET, '/settings');
        const { totalPeople } = await (await request.get('/api/stats')).json() as { totalPeople: number };
        const count = `${totalPeople.toLocaleString('en-US')} ${totalPeople === 1 ? 'person' : 'people'}`;
        const status = mainNav(page).getByRole('status', { name: `Ready, ${count}` });
        await expect(status).toBeVisible();
        // The dot alone on screen; the live region's text (for screen readers, which announce a
        // live region's text, not its name) states the state and count
        expect((await status.boundingBox())!.width).toBeLessThanOrEqual(40);
        await expect(status).toHaveText(`Ready, ${count}`);
        await status.focus();
        await expect(page.getByRole('tooltip')).toContainText(count);
    });
});

test.describe('App shell: search', () => {
    for (const [name, size] of Object.entries(WIDTHS)) {
        test(`the top bar's search button opens the palette (${name})`, async ({ page }) => {
            await open(page, size, '/settings');
            const search = topBar(page).getByRole('button', { name: 'Search', exact: true });
            await expect(search).toBeInViewport({ ratio: 1 });
            await search.click();
            await expect(palette(page)).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
        });
    }

    test('Cmd/Ctrl+K opens the palette everywhere, "/" only outside text fields', async ({ page }) => {
        await open(page, DESKTOP, '/people');
        const filter = page.getByPlaceholder(/search/i).first();
        await expect(filter).toBeVisible();

        await page.keyboard.press('ControlOrMeta+k');
        await expect(palette(page)).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);

        await page.keyboard.press('/');
        await expect(palette(page)).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);

        // In a text field "/" is typed, while Cmd/Ctrl+K still opens the palette
        await filter.focus();
        await page.keyboard.press('/');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(filter).toHaveValue('/');
        await page.keyboard.press('ControlOrMeta+k');
        await expect(palette(page)).toBeFocused();
        await page.keyboard.press('Escape');
    });
});

test.describe('App shell: toasts', () => {
    async function showToast(page: Page) {
        // A refused export toasts and changes nothing
        await page.route('**/api/export/gedcom', route => route.fulfill({ status: 503, json: { error: 'Loading' } }));
        await topBar(page).getByRole('button', { name: 'Search', exact: true }).click();
        await page.getByRole('option', { name: 'Export GEDCOM' }).click();
        const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'The tree is still loading' });
        await expect(toast).toBeVisible();
        // Sonner slides the toast in: measure once it has settled
        await expect(toast).toHaveAttribute('data-mounted', 'true');
        await page.waitForFunction(() => document.querySelector('[data-sonner-toast]')?.getAnimations({ subtree: true }).every(a => a.playState !== 'running'));
        return (await toast.boundingBox())!;
    }

    test('mobile: top centre', async ({ page }) => {
        await open(page, MOBILE, '/settings');
        const box = await showToast(page);
        expect(box.y).toBeLessThan(MOBILE.height / 4);
        expect(Math.abs(box.x + box.width / 2 - MOBILE.width / 2)).toBeLessThanOrEqual(2);
    });

    test('tablet and up: bottom right', async ({ page }) => {
        await open(page, TABLET, '/settings');
        const box = await showToast(page);
        expect(box.y + box.height).toBeGreaterThan(TABLET.height * 3 / 4);
        expect(box.x + box.width).toBeGreaterThan(TABLET.width * 3 / 4);
    });
});

test.describe('App shell: signed in', () => {
    test.use({ baseURL: AUTH_BASE });

    test('Settings → Account shows the user and role, and signs out', async ({ page }) => {
        await signInAs(page, AUTH_E2E_USER, '/settings');
        const account = page.getByRole('region', { name: 'Account' });
        await expect(account).toContainText(AUTH_E2E_USER);
        await expect(account).toContainText('admin');
        await account.getByRole('button', { name: 'Sign out' }).click();
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
    });

    test('mobile: the drawer has Sign out', async ({ page }) => {
        await signInAs(page, AUTH_E2E_USER, '/people');
        await page.setViewportSize(MOBILE);
        await menuButton(page).click();
        await drawer(page).getByRole('button', { name: 'Sign out' }).click();
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
    });
});
