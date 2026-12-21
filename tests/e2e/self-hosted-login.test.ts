import { test, expect } from '@playwright/test';
import { AUTH_E2E_USER, AUTH_E2E_PASSWORD } from './authFixture';

// The self-hosted setup: one backend serving the production client build
// (CLIENT_DIST), with a login configured (_meta/auth.yaml). Started on :3001
// by playwright.config.ts; the data directory is made by setup.ts.
const BASE = 'http://localhost:3001';

test.describe('Self-hosted instance with login', () => {
    test.use({ baseURL: BASE });

    test('a signed-out visitor sees only the login page, even on a deep link', async ({ page }) => {
        await page.goto('/people/N_graph-parent-bgp58m84');
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        await expect(page.locator('a[href="/people"]')).toHaveCount(0);
        await expect(page.getByText('Graph Parent')).toHaveCount(0);
    });

    test('the API and data assets stay closed without a login', async ({ request }) => {
        expect((await request.get(`${BASE}/api/people`)).status()).toBe(401);
        expect((await request.get(`${BASE}/assets/anything.jpg`)).status()).toBe(401);
    });

    test('a wrong password shows an error and stays on the login page', async ({ page }) => {
        await page.goto('/');
        await page.getByLabel('Username').fill(AUTH_E2E_USER);
        await page.getByLabel('Password').fill('not-the-password');
        await page.getByRole('button', { name: 'Sign in' }).click();
        await expect(page.getByRole('alert')).toHaveText('Invalid username or password');
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
    });

    test('signing in opens the page that was asked for, and signing out closes it again', async ({ page }) => {
        await page.goto('/people');
        await page.getByLabel('Username').fill(AUTH_E2E_USER);
        await page.getByLabel('Password').fill(AUTH_E2E_PASSWORD);
        await page.getByRole('button', { name: 'Sign in' }).click();

        await expect(page).toHaveURL(`${BASE}/people`);
        await expect(page.getByText('Graph Parent').first()).toBeVisible();

        // The session survives a reload, and client-side routes load directly.
        await page.goto('/people/N_graph-parent-bgp58m84');
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toHaveCount(0);
        await expect(page.getByText('Graph Parent').first()).toBeVisible();

        await page.getByRole('button', { name: 'Sign out' }).click();
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        expect((await page.request.get(`${BASE}/api/people`)).status()).toBe(401);
    });

    test('an expired session returns to the login page', async ({ page, context }) => {
        await page.goto('/');
        await page.getByLabel('Username').fill(AUTH_E2E_USER);
        await page.getByLabel('Password').fill(AUTH_E2E_PASSWORD);
        await page.getByRole('button', { name: 'Sign in' }).click();
        await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

        // Simulate the token expiring server-side, then use the app. A request the app makes
        // on its own (a poll) may meet the expired session first and show the login page
        // before the click, so the click is made only while the link is still there.
        await context.clearCookies();
        await page.evaluate(() => document.querySelector<HTMLAnchorElement>('a[href="/people"]')?.click());
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        // Whichever request met it, the gate holds: opening a page shows the login page, not the page
        await page.goto('/people');
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        await expect(page.getByText('Graph Parent')).toHaveCount(0);
    });
});
