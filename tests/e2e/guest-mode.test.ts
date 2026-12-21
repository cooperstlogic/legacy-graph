import { test, expect, type Browser } from '@playwright/test';
import { AUTH_E2E_USER, AUTH_E2E_EDITOR } from './authFixture';
import { AUTH_BASE, signInAs } from './authSession';

// Private people and guest mode on the self-hosted instance (:3001), SPECIFICATION.md §6.14.
const PARENT = 'N_graph-parent-bgp58m84';
const CHILD = 'N_graph-child-1r1szt1i';

/** Turn guest access on or off as the admin, through Settings → Users. */
async function setGuestAccess(browser: Browser, enabled: boolean) {
    const context = await browser.newContext({ baseURL: AUTH_BASE });
    const page = await context.newPage();
    await signInAs(page, AUTH_E2E_USER, '/settings');
    const checkbox = page.getByRole('checkbox', { name: /Guest access/ });
    if ((await checkbox.isChecked()) !== enabled) {
        await checkbox.click();
        await expect(page.getByText(enabled ? 'Guests can now browse without signing in.' : 'Guest access is off.')).toBeVisible();
    }
    await expect(checkbox).toBeChecked({ checked: enabled });
    await context.close();
}

/** Mark the child private or public as an editor, with the Identity panel's lock toggle. */
async function setChildPrivate(browser: Browser, value: boolean) {
    const context = await browser.newContext({ baseURL: AUTH_BASE });
    const page = await context.newPage();
    await signInAs(page, AUTH_E2E_EDITOR, `/people/${CHILD}`);
    const wanted = page.getByRole('button', { name: value ? 'Private: hidden from guests' : 'Mark private' });
    const other = page.getByRole('button', { name: value ? 'Mark private' : 'Private: hidden from guests' });
    await expect(wanted.or(other)).toBeVisible();
    if (await other.isVisible()) await other.click();
    await expect(wanted).toBeVisible();
    await context.close();
}

test.describe('Guest mode', () => {
    test.use({ baseURL: AUTH_BASE });

    test.afterAll(async ({ browser }) => {
        // Other files expect a login page and a public child: put both back
        await setChildPrivate(browser, false).catch(() => {});
        await setGuestAccess(browser, false);
    });

    test('a guest browses read-only without the private person, and can sign in', async ({ browser, page }) => {
        await setGuestAccess(browser, true);
        await setChildPrivate(browser, true);

        // A fresh page: no session cookie
        await page.goto('/people');
        await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await expect(page.getByText('Graph Parent').first()).toBeVisible();
        await expect(page.getByText('Graph Child')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'New Person' })).toHaveCount(0);

        // The parent's children show the private child as "Private Individual", without a link
        await page.goto(`/people/${PARENT}`);
        await expect(page.getByRole('heading', { name: 'Graph Parent' })).toBeVisible();
        await expect(page.getByTestId('private-person')).toHaveText('Private Individual');
        await expect(page.getByRole('button', { name: 'Mark private' })).toHaveCount(0);
        await expect(page.getByRole('tab', { name: 'History' })).toHaveCount(0);

        // Direct access to the private person: not found
        await page.goto(`/people/${CHILD}`);
        await expect(page.getByText('Person not found.')).toBeVisible();
        await expect(page.getByText('Graph Child')).toHaveCount(0);

        // Settings needs a login; signing in shows the login page, and the guest can go back
        await page.goto('/settings');
        await expect(page.getByText('Sign in to see settings')).toBeVisible();
        await page.getByRole('button', { name: 'Sign in' }).first().click();
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        await page.getByRole('button', { name: 'Continue as guest' }).click();
        await expect(page.getByText('Sign in to see settings')).toBeVisible();
    });

    test('an ended session asks to sign in, and continuing as a guest clears it', async ({ browser, page, context }) => {
        await setGuestAccess(browser, true);
        // A session cookie that no longer works (expired, password changed, user removed)
        await context.addCookies([{ name: 'token', value: 'an-expired-session', url: AUTH_BASE }]);

        await page.goto('/people');
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        await page.getByRole('button', { name: 'Continue as guest' }).click();

        // The stale cookie is gone, so the guest view works instead of failing with 401s
        await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await expect(page.getByText('Graph Parent').first()).toBeVisible();
        expect((await context.cookies(AUTH_BASE)).find(c => c.name === 'token')).toBeUndefined();
    });

    test('the Command Palette of a guest offers only Switch Theme, View Map and View Assets', async ({ browser, page }) => {
        await setGuestAccess(browser, true);
        await page.goto('/people');
        await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
        await page.keyboard.press('/');
        const actions = page.getByRole('group', { name: 'Actions' });
        await expect(actions.getByRole('option')).toHaveText(['Switch Theme', 'View Map', 'View Assets']);
    });

    test("a guest's navigation offers Sign in and no Settings, in every form (§6.2.2)", async ({ browser, page }) => {
        await setGuestAccess(browser, true);
        const nav = page.getByRole('navigation', { name: 'Main' });

        // Desktop's labelled rail, then the tablet's icon rail
        for (const size of [{ width: 1440, height: 900 }, { width: 820, height: 1180 }]) {
            await page.setViewportSize(size);
            await page.goto('/people');
            await expect(nav.getByRole('button', { name: 'Sign in' })).toBeVisible();
            await expect(nav.getByRole('link', { name: /^Settings/ })).toHaveCount(0);
            await expect(nav.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
        }

        // The phone's drawer: Sign in closes it and opens the login page
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole('button', { name: 'Open navigation' }).click();
        const drawer = page.getByRole('dialog', { name: 'Navigation' });
        await expect(drawer.getByRole('link', { name: /^Settings/ })).toHaveCount(0);
        await drawer.getByRole('button', { name: 'Sign in' }).click();
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        await page.getByRole('button', { name: 'Continue as guest' }).click();
        await expect(page.getByRole('button', { name: 'Open navigation' })).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    test('signed-in users still see the private person, marked private', async ({ browser, page }) => {
        await setGuestAccess(browser, true);
        await setChildPrivate(browser, true);
        await signInAs(page, AUTH_E2E_EDITOR, `/people/${CHILD}`);
        await expect(page.getByRole('heading', { name: 'Graph Child' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Private: hidden from guests' })).toBeVisible();
    });
});
