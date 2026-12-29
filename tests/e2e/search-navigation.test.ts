import { test, expect } from '@playwright/test';
import { waitForDashboard } from './helpers';

const API = 'http://localhost:3000/api';

test.describe('CUJ 2: Search Navigation', () => {
    let personId: string;

    test.beforeEach(async ({ page, request }) => {
        // Its own person: the fixture has nobody of this name, and other tests' imports may not have run
        const created = await request.post(`${API}/people`, { data: { names: [{ first: 'Searchable', last: 'Bach', primary: true }], sex: 'U' } });
        personId = (await created.json()).id;
        // Wait for the app to be ready before interacting
        await page.goto('/');
        await waitForDashboard(page);
    });

    test.afterEach(async ({ request }) => {
        await request.delete(`${API}/people/${personId}`);
    });

    test('opens command palette, searches, and navigates to person detail', async ({ page }) => {
        // beforeEach already navigated to '/' and waited for hydration

        // 1. Open command palette via the search button in the top bar
        await page.getByRole('button', { name: /search/i }).first().click();

        // The command palette / search dialog should open
        // The CommandPalette uses a cmdk dialog
        const cmdInput = page.locator('input[placeholder*="Search"]').first();
        await expect(cmdInput).toBeVisible({ timeout: 5_000 });

        // 2. Type the name of the person made above
        await cmdInput.type('Bach');

        // 3. Wait for results (toBeVisible timeout covers debounce + network latency)
        const firstResult = page.locator('[cmdk-item], [role="option"]').first();
        await expect(firstResult).toBeVisible({ timeout: 8_000 });

        // 4. Click first result
        await firstResult.click();

        // 5. Assert navigation to /people/:id
        await page.waitForURL(/\/people\/N_/, { timeout: 10_000 });

        // 6. Assert person detail page shows correct name (the page title, the top bar's h1)
        await expect(page.getByRole('banner').getByRole('heading', { level: 1 })).toContainText(/bach/i, { timeout: 5_000 });
    });

    test('search button in top bar opens command palette', async ({ page }) => {
        await page.goto('/');

        // Click the search button in the top bar
        await page.getByRole('button', { name: /search/i }).first().click();

        // Palette should open
        const cmdInput = page.locator('input[placeholder*="Search"]').first();
        await expect(cmdInput).toBeVisible({ timeout: 5_000 });
    });
});
