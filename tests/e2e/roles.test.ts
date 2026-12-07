import { test, expect, type Page } from '@playwright/test';
import { AUTH_E2E_PASSWORD, AUTH_E2E_EDITOR, AUTH_E2E_VIEWER } from './authFixture';

// Roles on the self-hosted instance (:3001, see self-hosted-login.test.ts).
const BASE = 'http://localhost:3001';
const PERSON = 'N_graph-parent-bgp58m84';

async function signIn(page: Page, username: string, path = '/people') {
    await page.goto(path);
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(AUTH_E2E_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test.describe('Roles on a self-hosted instance', () => {
    test.use({ baseURL: BASE });

    test('a viewer can read but sees no editing controls', async ({ page }) => {
        await signIn(page, AUTH_E2E_VIEWER);
        await expect(page.getByText('Graph Parent').first()).toBeVisible();
        await expect(page.getByRole('button', { name: 'New Person' })).toHaveCount(0);

        await page.goto(`/people/${PERSON}`);
        await expect(page.getByRole('heading', { name: 'Graph Parent' })).toBeVisible();
        await expect(page.getByRole('button', { name: 'Add Event' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Manage Relationships' })).toHaveCount(0);
        await expect(page.getByTitle('Click to edit name')).toBeDisabled();

        await page.goto('/stories');
        await expect(page.getByRole('button', { name: 'New Story' })).toHaveCount(0);

        await page.goto('/settings');
        await expect(page.getByText('Import GEDCOM')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Force Rebuild' })).toHaveCount(0);
    });

    test('a viewer that tries to write gets a 403 and a toast', async ({ page }) => {
        await signIn(page, AUTH_E2E_VIEWER);
        const status = await page.evaluate(async () => (await fetch('/api/people', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ names: [{ first: 'Not', last: 'Allowed', primary: true }], sex: 'U' }),
        })).status);
        expect(status).toBe(403);
        await expect(page.getByText("You don't have permission to do that.")).toBeVisible();
    });

    test('an editor can edit but not use admin-only controls', async ({ page }) => {
        await signIn(page, AUTH_E2E_EDITOR);
        await expect(page.getByRole('button', { name: 'New Person' })).toBeVisible();

        await page.goto(`/people/${PERSON}`);
        await expect(page.getByRole('button', { name: 'Add Event' })).toBeVisible();
        await expect(page.getByTitle('Click to edit name')).toBeEnabled();

        await page.goto('/settings');
        await expect(page.getByText('Import GEDCOM')).toBeVisible();
        await expect(page.getByRole('radio', { name: /Replace existing people/ })).toBeDisabled();
        await expect(page.getByRole('radio', { name: 'Add to existing people' })).toBeChecked();
        await expect(page.getByRole('button', { name: 'Force Rebuild' })).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Create Snapshot' })).toBeVisible();

        expect((await page.request.post(`${BASE}/api/system/rebuild`)).status()).toBe(403);
    });
});
