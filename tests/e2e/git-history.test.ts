import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

/**
 * Settings → Git History & Recovery (SPECIFICATION.md §6.12): status, Commit Now, the
 * history log and snapshots. The e2e backend runs with COMMIT_DEBOUNCE_MS=600000, so a
 * write stays pending until something commits it.
 */
const API = 'http://localhost:3000/api';

async function createPerson(request: APIRequestContext, first: string, last: string) {
    const res = await request.post(`${API}/people`, {
        data: { names: [{ first, last, primary: true }], sex: 'U' },
    });
    expect(res.status()).toBe(201);
    return (await res.json()).id as string;
}

function section(page: Page, name: string) {
    return page.getByRole('region', { name });
}

test.describe('Git history in Settings', () => {
    const personIds: string[] = [];
    const snapshots: string[] = [];

    test.afterAll(async ({ request }) => {
        for (const id of personIds) await request.delete(`${API}/people/${id}`);
        for (const name of snapshots) await request.delete(`${API}/system/snapshots/${encodeURIComponent(name)}`);
        await request.post(`${API}/system/commit`, { data: {} });
    });

    test('System Status shows heap use and the last hydration', async ({ page }) => {
        await page.goto('/settings');
        const status = section(page, 'System Status');
        await expect(status.getByRole('progressbar', { name: 'Heap usage' })).toBeVisible();
        await expect(status).toContainText(/\d+ MB \/ \d+ MB/);
        await expect(status).toContainText(/Last hydration: [\d.]+ ?m?s/);
    });

    test('a pending write shows in Git Status and the sidebar; Commit Now commits it with my message', async ({ page, request }) => {
        const stamp = Date.now().toString(36);
        const last = `Pending${stamp}`;

        // Nothing to commit: Clean and no dot, although the server has written its caches to _meta/
        await request.post(`${API}/system/commit`, { data: {} });
        await page.goto('/settings');
        const gitStatus = section(page, 'Git Status');
        await expect(gitStatus.getByText('Clean', { exact: true })).toBeVisible();
        await expect(page.getByTestId('git-dirty-indicator')).toHaveCount(0);

        personIds.push(await createPerson(request, 'Gitty', last));
        await page.reload();
        await expect(gitStatus.getByText(/^\d+ pending$/)).toBeVisible();
        await expect(gitStatus.getByRole('list', { name: 'Pending changes' })).toContainText(`Gitty ${last}`);
        await expect(page.getByTestId('git-dirty-indicator')).toBeVisible();

        const message = `E2E commit ${stamp}`;
        await gitStatus.getByLabel('Commit message').fill(message);
        await gitStatus.getByRole('button', { name: 'Commit Now' }).click();
        await expect(page.getByText('Changes committed')).toBeVisible();
        await expect(gitStatus.getByRole('list', { name: 'Pending changes' })).toHaveCount(0);
        await expect(gitStatus.getByRole('button', { name: 'Commit Now' })).toBeDisabled();
        await expect(gitStatus).toContainText(message);

        // Newest first in the history log, with who made it and what it changed
        const history = section(page, 'History Log');
        const row = history.getByRole('button', { name: new RegExp(message) });
        await expect(row).toBeVisible();
        await row.click();
        const files = history.getByRole('list', { name: `Files changed in ${message}` });
        await expect(files.getByRole('listitem').filter({ hasText: `people/${personIds[0]}.yaml` })).toContainText('+');
    });

    test('the history log shows a commit made while I was on another page', async ({ page, request }) => {
        await page.goto('/settings');
        await expect(section(page, 'History Log').getByRole('button').first()).toBeVisible();

        await page.locator('a[href="/people"]').click();
        // The People page itself, not just the URL: until its route has loaded, Settings is
        // still mounted and clicking back would not remount it
        await expect(page.getByRole('button', { name: 'New Person' })).toBeVisible();
        // Stands in for the automatic commit a few seconds after an edit
        const message = `Committed elsewhere ${Date.now().toString(36)}`;
        personIds.push(await createPerson(request, 'Elsewhere', 'Commit'));
        const commit = await request.post(`${API}/system/commit`, { data: { message } });
        expect(commit.status()).toBe(200);
        expect((await commit.json()).committed).toBe(true);

        await page.getByRole('link', { name: /^Settings/ }).click();
        await expect(section(page, 'History Log').getByRole('button', { name: new RegExp(message) })).toBeVisible();
    });

    test('the history log pages through commits', async ({ page, request }) => {
        // Enough commits for a second page of 20
        const total = (await (await request.get(`${API}/system/git-log?limit=1`)).json()).totalCount as number;
        for (let i = total; i < 22; i++) {
            personIds.push(await createPerson(request, 'Paging', `Commit${i}`));
            await request.post(`${API}/system/commit`, { data: { message: `Paging commit ${i}` } });
        }

        await page.goto('/settings');
        const history = section(page, 'History Log');
        await expect(history.getByText(/^Page 1 of \d+$/)).toBeVisible();
        const firstOnPage1 = await history.getByRole('button', { name: /^[0-9a-f]{7} / }).first().textContent();
        await history.getByRole('button', { name: 'Older' }).click();
        await expect(history.getByText(/^Page 2 of \d+$/)).toBeVisible();
        await expect(history.getByRole('button', { name: /^[0-9a-f]{7} / }).first()).not.toHaveText(firstOnPage1!);
        await history.getByRole('button', { name: 'Newer' }).click();
        await expect(history.getByText(/^Page 1 of \d+$/)).toBeVisible();
    });

    test('creates a snapshot of the current commit and deletes it', async ({ page, request }) => {
        const name = `e2e-snap-${Date.now().toString(36)}`;
        snapshots.push(name);
        // A snapshot commits pending writes first: commit them now so HEAD stays put
        await request.post(`${API}/system/commit`, { data: {} });
        const head = (await (await request.get(`${API}/system/git-status`)).json()).lastCommit.hash as string;

        await page.goto('/settings');
        const snaps = section(page, 'Snapshots');
        await snaps.getByRole('button', { name: 'New Snapshot' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Name').fill(name);
        await dialog.getByLabel('Description').fill('Before the e2e cleanup');
        await dialog.getByRole('button', { name: 'Create' }).click();
        await expect(dialog).toHaveCount(0);

        const card = snaps.getByRole('article', { name });
        await expect(card).toBeVisible();
        await expect(card).toContainText(head);

        await card.getByRole('button', { name: `Delete snapshot ${name}` }).click();
        await page.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(card).toHaveCount(0);
        expect((await (await request.get(`${API}/system/snapshots`)).json()).snapshots
            .map((s: { name: string }) => s.name)).not.toContain(name);
    });

    test('an invalid snapshot name shows the server error and keeps the dialog open', async ({ page }) => {
        await page.goto('/settings');
        await section(page, 'Snapshots').getByRole('button', { name: 'New Snapshot' }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByLabel('Name').fill('has space');
        await dialog.getByRole('button', { name: 'Create' }).click();
        await expect(dialog.getByRole('alert')).toBeVisible();
        await expect(dialog).toBeVisible();
    });
});
