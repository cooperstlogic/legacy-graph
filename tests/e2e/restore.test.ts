import { test, expect, type APIRequestContext } from '@playwright/test';

/**
 * Restore (SPECIFICATION.md §6.12 RestoreDialog, person History tab, §7.2 restore and branch).
 * The full restore goes back to a snapshot of the state the test started from and then
 * starts a branch there, so the data later test files see is unchanged.
 */
const API = 'http://localhost:3000/api';

async function commit(request: APIRequestContext, message?: string) {
    const res = await request.post(`${API}/system/commit`, { data: message ? { message } : {} });
    expect(res.status()).toBe(200);
}

async function rename(request: APIRequestContext, id: string, first: string) {
    const current = await (await request.get(`${API}/people/${id}`)).json();
    const res = await request.put(`${API}/people/${id}`, {
        data: { names: [{ first, last: 'Restorable', primary: true }] },
        headers: { 'If-Match': `"${current._version}"` },
    });
    expect(res.status()).toBe(200);
}

test.describe('Restore', () => {
    const personIds: string[] = [];
    const snapshots: string[] = [];

    test.afterAll(async ({ request }) => {
        for (const id of personIds) await request.delete(`${API}/people/${id}`);
        for (const name of snapshots) await request.delete(`${API}/system/snapshots/${encodeURIComponent(name)}`);
        await commit(request);
    });

    test('restores one person from their History tab as a new commit', async ({ page, request }) => {
        const created = await request.post(`${API}/people`, {
            data: { names: [{ first: 'Original', last: 'Restorable', primary: true }], sex: 'F' },
        });
        expect(created.status()).toBe(201);
        const id = (await created.json()).id as string;
        personIds.push(id);
        await commit(request);
        await rename(request, id, 'Changed');
        await commit(request);

        await page.goto(`/people/${id}`);
        await expect(page.getByRole('heading', { name: 'Changed Restorable' })).toBeVisible();
        await page.getByRole('tab', { name: 'History' }).click();
        const history = page.getByRole('list', { name: 'Person history' });
        await expect(history.getByRole('listitem')).toHaveCount(2);
        await expect(history.getByRole('listitem').first()).toContainText('latest');

        // The older version: when the person was still "Original"
        await history.getByRole('listitem').nth(1).getByRole('button', { name: /^Restore this version/ }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('safe');
        const name = dialog.getByRole('table', { name: 'What changes' }).getByRole('row', { name: /^Name/ });
        await expect(name).toContainText('Changed Restorable');
        await expect(name).toContainText('Original Restorable');
        await dialog.getByRole('button', { name: 'Restore this person' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(page.getByText(/^Restored this person to [0-9a-f]{7}$/)).toBeVisible();

        await expect(page.getByRole('heading', { name: 'Original Restorable' })).toBeVisible();
        await expect(history.getByRole('listitem')).toHaveCount(3);
        await expect(history.getByRole('listitem').first()).toContainText('restored from');
    });

    test('the History tab starts on the first page for each person', async ({ page, request }) => {
        const stamp = Date.now().toString(36);
        const parent = await request.post(`${API}/people`, {
            data: { names: [{ first: 'Parent', last: `Hist${stamp}`, primary: true }], sex: 'F' },
        });
        const parentId = (await parent.json()).id as string;
        personIds.push(parentId);
        const child = await request.post(`${API}/people`, {
            data: {
                names: [{ first: 'Version0', last: 'Restorable', primary: true }],
                sex: 'M',
                relationships: { parents: [{ id: parentId, type: 'biological' }] },
            },
        });
        expect(child.status()).toBe(201);
        const childId = (await child.json()).id as string;
        personIds.push(childId);
        await commit(request);
        // 12 commits for the child: two pages of 10
        for (let i = 1; i <= 11; i++) {
            await rename(request, childId, `Version${i}`);
            await commit(request);
        }

        await page.goto(`/people/${childId}`);
        await page.getByRole('tab', { name: 'History' }).click();
        const history = page.getByRole('list', { name: 'Person history' });
        await expect(history.getByRole('listitem')).toHaveCount(10);
        await page.getByRole('button', { name: 'Older' }).click();
        await expect(history.getByRole('listitem')).toHaveCount(2);

        await page.getByRole('link', { name: new RegExp(`Parent Hist${stamp}`) }).first().click();
        await expect(page.getByRole('heading', { name: `Parent Hist${stamp}` })).toBeVisible();
        await page.getByRole('tab', { name: 'History' }).click();
        await expect(history.getByRole('listitem')).toHaveCount(1);
        await expect(history.getByRole('listitem')).toContainText(`Parent Hist${stamp}`);
    });

    test('a full restore to a snapshot rebuilds the graph; a branch then leaves detached HEAD', async ({ page, request }) => {
        const stamp = Date.now().toString(36);
        const snapshot = `e2e-before-restore-${stamp}`;
        snapshots.push(snapshot);
        expect((await request.post(`${API}/system/snapshot`, { data: { name: snapshot } })).status()).toBe(200);
        const branchBefore = (await (await request.get(`${API}/system/git-status`)).json()).branch as string;

        // A change made after the snapshot, which the restore takes away
        const created = await request.post(`${API}/people`, {
            data: { names: [{ first: 'Gone', last: `After${stamp}`, primary: true }], sex: 'U' },
        });
        const goneId = (await created.json()).id as string;
        await commit(request);

        await page.goto('/settings');
        // The badge truncates long names; its title has the whole name
        await expect(page.getByRole('region', { name: 'Git Status' }).getByTitle(branchBefore, { exact: true })).toBeVisible();

        // Hold the rebuild in view: the status reports loading, and the stream sends one
        // progress event and no reconnect, until the test lets go. (That the real server
        // reports loading once the restore has answered is tested in tests/api/GitBranch.test.ts.)
        let holdLoading = false;
        await page.route('**/api/system/status', async route => {
            const response = await route.fetch();
            const body = await response.json();
            await route.fulfill({ response, json: holdLoading ? { ...body, hydrationState: 'loading' } : body });
        });
        await page.route('**/api/system/hydration/stream', route => holdLoading
            ? route.fulfill({
                status: 200,
                headers: { 'Content-Type': 'text/event-stream' },
                body: 'retry: 600000\nevent: progress\ndata: {"phase":"Rebuilding the graph","percent":40,"loaded":2,"total":5}\n\n',
            })
            : route.continue());

        const card = page.getByRole('region', { name: 'Snapshots' }).getByRole('article', { name: snapshot });
        await card.getByRole('button', { name: `Restore snapshot ${snapshot}` }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('detached HEAD');
        holdLoading = true;
        await dialog.getByRole('button', { name: 'Restore to this commit' }).click();

        await page.waitForURL('http://localhost:5173/');
        await expect(page.getByText('Rebuilding the graph')).toBeVisible();
        holdLoading = false;
        await expect(page.getByText('Rebuilding the graph')).toHaveCount(0);

        expect((await request.get(`${API}/people/${goneId}`)).status()).toBe(404);

        await page.goto('/settings');
        const gitStatus = page.getByRole('region', { name: 'Git Status' });
        await expect(gitStatus.getByRole('status')).toContainText('Detached HEAD');
        await gitStatus.getByLabel('Branch name').fill(`e2e-restored-${stamp}`);
        await gitStatus.getByRole('button', { name: 'Create branch' }).click();
        await expect(page.getByText(`Now on branch e2e-restored-${stamp}`)).toBeVisible();
        await expect(gitStatus.getByRole('status')).toHaveCount(0);
        expect((await (await request.get(`${API}/system/git-status`)).json()).branch).toBe(`e2e-restored-${stamp}`);
    });

    test('the hydration overlay stays dismissed when its stream keeps failing while the server loads', async ({ page }) => {
        // E.g. behind a proxy that buffers server-sent events: every stream ends at once,
        // and the status keeps saying loading
        let streams = 0;
        await page.route('**/api/system/status', async route => {
            const response = await route.fetch();
            await route.fulfill({ response, json: { ...(await response.json()), hydrationState: 'loading' } });
        });
        await page.route('**/api/system/hydration/stream', route => {
            streams++;
            return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: 'retry: 50\n\n' });
        });
        await page.goto('/settings');
        await expect.poll(() => streams).toBeGreaterThanOrEqual(3);
        // Given up: no new connections while the status still says loading
        const settled = streams;
        await page.waitForTimeout(1500);
        expect(streams).toBeLessThanOrEqual(settled + 1);
    });

    test('the History Log offers a full restore of a commit, and Cancel changes nothing', async ({ page, request }) => {
        const before = (await (await request.get(`${API}/system/git-status`)).json()).lastCommit.fullHash as string;
        await page.goto('/settings');
        const history = page.getByRole('region', { name: 'History Log' });
        await history.getByRole('button', { name: /^[0-9a-f]{7} / }).nth(1).click();
        await history.getByRole('button', { name: 'Restore to this commit' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toContainText('This will restore all files');
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toHaveCount(0);
        expect((await (await request.get(`${API}/system/git-status`)).json()).lastCommit.fullHash).toBe(before);
    });
});
