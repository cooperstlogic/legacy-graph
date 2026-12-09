import { test, expect, type Page } from '@playwright/test';
import { AUTH_E2E_PASSWORD, AUTH_E2E_USER, AUTH_E2E_EDITOR, AUTH_E2E_VIEWER } from './authFixture';

// Roles on the self-hosted instance (:3001, see self-hosted-login.test.ts).
const BASE = 'http://localhost:3001';
const PERSON = 'N_graph-parent-bgp58m84';
// 1×1 transparent PNG
const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

// One sign-in per user for the whole file: the login route allows 10 per minute per IP,
// shared with self-hosted-login.test.ts.
const sessionCookies = new Map<string, { name: string; value: string; url: string }>();

async function signIn(page: Page, username: string, path = '/people') {
    let cookie = sessionCookies.get(username);
    if (!cookie) {
        const res = await page.request.post(`${BASE}/api/auth/login`, { data: { username, password: AUTH_E2E_PASSWORD } });
        expect(res.status()).toBe(200);
        const token = /token=([^;]+)/.exec(res.headers()['set-cookie'] ?? '')?.[1];
        expect(token).toBeTruthy();
        cookie = { name: 'token', value: token!, url: BASE };
        sessionCookies.set(username, cookie);
    }
    await page.context().addCookies([cookie]);
    await page.goto(path);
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

    test('an editor removes a story photo without deleting the file', async ({ page }) => {
        await signIn(page, AUTH_E2E_EDITOR);
        const created = await page.request.post(`${BASE}/api/stories`, { data: { title: 'Editor photo story', content: '' } });
        expect(created.status()).toBe(201);
        const id = (await created.json()).id as string;
        const upload = await page.request.put(`${BASE}/api/stories/${id}/media`, {
            multipart: { file: { name: 'pic.png', mimeType: 'image/png', buffer: PNG_1PX } },
        });
        expect(upload.status()).toBe(200);
        const filename = (await upload.json()).metadata.assets[0] as string;

        await page.goto(`/stories/${id}?mode=edit`);
        const thumb = page.getByRole('button', { name: 'Remove photo' });
        await thumb.locator('..').hover();
        await thumb.click();
        await expect(page.getByRole('dialog').getByRole('button', { name: 'Delete file' })).toHaveCount(0);
        await page.getByRole('dialog').getByRole('button', { name: 'Remove from story' }).click();
        await expect(page.getByText('Photo removed from story')).toBeVisible();

        expect((await page.request.get(`${BASE}/assets/${filename}`)).status()).toBe(200);
        const story = await (await page.request.get(`${BASE}/api/stories/${id}`)).json();
        expect(story.metadata.assets ?? []).not.toContain(filename);
    });

    test('a viewer opening /stories/new sees not found, not an empty page', async ({ page }) => {
        await signIn(page, AUTH_E2E_VIEWER, '/stories/new');
        await expect(page.getByText('Story not found.')).toBeVisible();
        await expect(page.getByPlaceholder('Story title…')).toHaveCount(0);
    });

    test("an editor's Discard on a new story says uploads stay in the gallery", async ({ page }) => {
        await signIn(page, AUTH_E2E_EDITOR, '/stories/new');
        await page.getByRole('button', { name: 'Discard' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('uploaded images stay in the asset gallery');
        await expect(dialog).not.toContainText('will be deleted');
        await dialog.getByRole('button', { name: 'Keep editing' }).click();
    });

    test("an admin's Delete file says when the file was kept because it is still used", async ({ page }) => {
        await signIn(page, AUTH_E2E_USER);
        const created = await page.request.post(`${BASE}/api/stories`, { data: { title: 'Admin shared photo story', content: '' } });
        expect(created.status()).toBe(201);
        const id = (await created.json()).id as string;
        const upload = await page.request.put(`${BASE}/api/stories/${id}/media`, {
            multipart: { file: { name: 'shared.png', mimeType: 'image/png', buffer: PNG_1PX } },
        });
        expect(upload.status()).toBe(200);
        const filename = (await upload.json()).metadata.assets[0] as string;
        const person = await page.request.post(`${BASE}/api/people`, {
            data: { names: [{ first: 'Photo', last: 'Holder', primary: true }], sex: 'U', assets: [filename] },
        });
        expect(person.status()).toBe(201);
        const personId = (await person.json()).id as string;

        try {
            await page.goto(`/stories/${id}?mode=edit`);
            const thumb = page.getByRole('button', { name: 'Remove photo' });
            await thumb.locator('..').hover();
            await thumb.click();
            await page.getByRole('dialog').getByRole('button', { name: 'Delete file' }).click();
            await expect(page.getByText('Photo removed from story. The file is still used elsewhere, so it was kept.')).toBeVisible();
            expect(await page.getByText('Photo deleted').count()).toBe(0);
            expect((await page.request.get(`${BASE}/assets/${filename}`)).status()).toBe(200);
        } finally {
            await page.request.delete(`${BASE}/api/people/${personId}`);
            await page.request.delete(`${BASE}/api/stories/${id}`);
        }
    });

    test('a refused GEDCOM import shows only the permission toast', async ({ page }) => {
        await signIn(page, AUTH_E2E_USER, '/settings');
        await page.route('**/api/import/gedcom', (route) => route.fulfill({
            status: 403, json: { error: "You don't have permission to do that", code: 'FORBIDDEN' },
        }));
        await page.locator('input[type="file"][accept=".ged"]').setInputFiles({
            name: 'refused.ged', mimeType: 'text/plain', buffer: Buffer.from('0 HEAD\n0 TRLR\n'),
        });
        await page.getByRole('radio', { name: 'Add to existing people' }).click();
        await page.getByRole('button', { name: 'Import File' }).click();
        await page.getByRole('button', { name: 'Yes, Import' }).click();
        await expect(page.getByText("You don't have permission to do that.")).toBeVisible();
        await expect(page.getByRole('button', { name: 'Import File' })).toBeEnabled();
        expect(await page.getByText("You don't have permission to do that", { exact: true }).count()).toBe(0);
    });

    test('a refused save shows only the permission toast', async ({ page }) => {
        await signIn(page, AUTH_E2E_EDITOR, `/people/${PERSON}`);
        await page.route(`**/api/people/${PERSON}`, (route) => route.request().method() === 'PUT'
            ? route.fulfill({ status: 403, json: { error: "You don't have permission to do that", code: 'FORBIDDEN' } })
            : route.continue());
        await page.getByTitle('Click to edit name').click();
        await page.getByPlaceholder('Last name').fill('Refused');
        await page.getByPlaceholder('Last name').press('Enter');
        await expect(page.getByText("You don't have permission to do that.")).toBeVisible();

        // A later save's toast comes after any toast the refused save would have shown,
        // so once it is up, the refused save's own failure toast has had its chance.
        await page.unroute(`**/api/people/${PERSON}`);
        await page.getByTitle('Click to edit name').click();
        await page.getByPlaceholder('Last name').fill('Parent');
        await page.getByPlaceholder('Last name').press('Enter');
        await expect(page.getByText('Name updated.')).toBeVisible();
        // Counted once, not retried: a retrying assertion would wait for the toast to expire
        expect(await page.getByText('Failed to update name.').count()).toBe(0);
    });

    test('GEDCOM import falls back to additive when the user loses admin', async ({ page }) => {
        await signIn(page, AUTH_E2E_USER, '/settings');
        await expect(page.getByRole('radio', { name: /Replace existing people/ })).toBeChecked();

        // The role drops while the page is open; a 403 makes the client re-check the session
        await page.route('**/api/auth/session', (route) => route.fulfill({
            json: { authEnabled: true, username: AUTH_E2E_USER, role: 'editor' },
        }));
        await page.route('**/api/forbidden-probe', (route) => route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } }));
        await page.evaluate(() => fetch('/api/forbidden-probe'));

        await expect(page.getByRole('radio', { name: /Replace existing people/ })).toBeDisabled();
        await expect(page.getByRole('radio', { name: 'Add to existing people' })).toBeChecked();
    });
});
