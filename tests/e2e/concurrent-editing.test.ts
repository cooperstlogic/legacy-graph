import { test, expect, type APIRequestContext } from '@playwright/test';

/**
 * Optimistic concurrency (SPECIFICATION.md §5.5). Another user's save lands while this
 * user is editing; this user's next save must get the Conflict dialog instead of silently
 * overwriting it, and must never lose this user's text.
 */
const API = 'http://localhost:3000/api';

async function getJson(request: APIRequestContext, path: string) {
    const res = await request.get(`${API}${path}`);
    expect(res.ok()).toBeTruthy();
    return res.json();
}

/** Someone else's save: PUT with the current version, as their client would. */
async function saveAsSomeoneElse(request: APIRequestContext, path: string, data: Record<string, unknown>) {
    const current = await getJson(request, path);
    const res = await request.put(`${API}${path}`, {
        data,
        headers: { 'If-Match': `"${current._version}"` },
    });
    expect(res.status()).toBe(200);
}

test.describe('Concurrent editing', () => {
    test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

    const storyIds: string[] = [];
    let personId: string | undefined;

    test.afterAll(async ({ request }) => {
        for (const id of storyIds) await request.delete(`${API}/stories/${id}`);
        if (personId) await request.delete(`${API}/people/${personId}`);
    });

    async function createStory(request: APIRequestContext) {
        const res = await request.post(`${API}/stories`, { data: { title: 'Shared Story', content: 'Original body' } });
        expect(res.ok()).toBeTruthy();
        const id = (await res.json()).id as string;
        storyIds.push(id);
        return id;
    }

    async function startEditingStory(page: import('@playwright/test').Page, id: string) {
        await page.goto(`/stories/${id}`);
        await page.getByRole('button', { name: 'Edit Story' }).click();
        await page.waitForURL(/mode=edit/);
        const editor = page.locator('[contenteditable="true"]').first();
        await expect(editor).toContainText('Original body');
        return editor;
    }

    test('story auto-save after someone else saved opens the Conflict dialog; Overwrite keeps my text', async ({ page, request }) => {
        const id = await createStory(request);
        const editor = await startEditingStory(page, id);

        await saveAsSomeoneElse(request, `/stories/${id}`, { content: 'Their rewrite' });

        await editor.click();
        await page.keyboard.press('End');
        await page.keyboard.type(' and my addition');

        // Auto-save (3 s) gets 409: nothing of mine is saved yet, and the dialog shows both
        const dialog = page.getByTestId('conflict-dialog');
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await expect(dialog.getByLabel('Their version')).toHaveValue(/Their rewrite/);
        await expect(dialog.getByLabel('Your version')).toHaveValue(/Original body and my addition/);
        await expect(dialog).toContainText('changed it');
        expect((await getJson(request, `/stories/${id}`)).content).toBe('Their rewrite');

        await dialog.getByRole('button', { name: 'Overwrite with mine' }).click();
        await expect(dialog).toBeHidden();
        await expect.poll(async () => (await getJson(request, `/stories/${id}`)).content, { timeout: 10_000 })
            .toContain('Original body and my addition');
        await expect(editor).toContainText('Original body and my addition');
    });

    test('story conflict: Keep theirs shows their version and copies mine to the clipboard', async ({ page, request }) => {
        const id = await createStory(request);
        const editor = await startEditingStory(page, id);

        await saveAsSomeoneElse(request, `/stories/${id}`, { content: 'Their rewrite' });

        await editor.click();
        await page.keyboard.press('End');
        await page.keyboard.type(' mine to keep');

        const dialog = page.getByTestId('conflict-dialog');
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await dialog.getByRole('button', { name: 'Keep theirs' }).click();
        await expect(dialog).toBeHidden();

        await expect(page.locator('[contenteditable="true"]').first()).toContainText('Their rewrite');
        expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Original body mine to keep');

        // No further auto-save overwrites theirs
        await page.waitForTimeout(4_000);
        expect((await getJson(request, `/stories/${id}`)).content).toBe('Their rewrite');
    });

    test('discard after someone else saved does not revert, and shows their version', async ({ page, request }) => {
        const id = await createStory(request);
        const editor = await startEditingStory(page, id);

        await editor.click();
        await page.keyboard.press('End');
        await page.keyboard.type(' auto-saved');
        // Wait for my auto-save to land, then someone else saves on top of it
        await expect.poll(async () => (await getJson(request, `/stories/${id}`)).content, { timeout: 10_000 })
            .toContain('Original body auto-saved');
        await saveAsSomeoneElse(request, `/stories/${id}`, { content: 'Their rewrite' });

        await page.getByRole('button', { name: 'Discard' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Discard' }).click();

        await expect(page.getByText(/Not reverted/)).toBeVisible();
        await expect(page).not.toHaveURL(/mode=edit/);
        await expect(page.getByText('Their rewrite')).toBeVisible();
        await expect(page.getByText('Original body', { exact: true })).toHaveCount(0);
        expect((await getJson(request, `/stories/${id}`)).content).toBe('Their rewrite');
    });

    test('my own upload while the notebook is open does not make my notebook save conflict', async ({ page, request }) => {
        const res = await request.post(`${API}/people`, {
            data: { names: [{ first: 'Own', last: 'Upload', primary: true }], sex: 'U' },
        });
        const ownId = (await res.json()).id as string;
        try {
            await page.goto(`/people/${ownId}`);
            await page.getByRole('tab', { name: 'Notebook' }).click();
            await page.getByRole('button', { name: 'Edit' }).click();

            // Upload a photo in the same tab: it rewrites the person file under the open notebook
            await page.getByRole('tab', { name: /Assets/ }).click();
            await page.locator('input[type="file"]').setInputFiles({
                name: 'own-upload.png',
                mimeType: 'image/png',
                buffer: Buffer.from(
                    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
                    'base64',
                ),
            });
            await expect(page.getByText('Asset uploaded.')).toBeVisible();

            await page.getByRole('tab', { name: 'Notebook' }).click();
            const editor = page.locator('[contenteditable="true"]').first();
            await editor.click();
            await page.keyboard.type('Notes after my upload');
            await page.getByRole('button', { name: 'Save' }).click();

            await expect.poll(async () => (await getJson(request, `/people/${ownId}`)).scrapbook_md, { timeout: 10_000 })
                .toContain('Notes after my upload');
            await expect(page.getByTestId('conflict-dialog')).toBeHidden();
            expect((await getJson(request, `/people/${ownId}`)).assets).toHaveLength(1);
        } finally {
            const person = await getJson(request, `/people/${ownId}`);
            for (const asset of person.assets as string[]) {
                await request.delete(`${API}/people/${ownId}/media/${asset}?permanent=true`);
            }
            await request.delete(`${API}/people/${ownId}`);
        }
    });

    test('event dialog: Update waits for an upload in flight, then keeps the file on the event', async ({ page, request }) => {
        const res = await request.post(`${API}/people`, {
            data: {
                names: [{ first: 'Slow', last: 'Upload', primary: true }], sex: 'U',
                events: [{ type: 'birth', date: '1900' }],
            },
        });
        const ownId = (await res.json()).id as string;
        // Hold the event-media upload until the test releases it
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route('**/api/people/*/events/*/media', async route => {
            await held;
            // The page may be gone by then if the test failed first
            await route.continue().catch(() => {});
        });
        try {
            await page.goto(`/people/${ownId}`);
            await page.getByTitle('Edit birth event').click();
            const dialog = page.getByRole('dialog');
            const update = dialog.getByRole('button', { name: 'Update' });
            const deleteEvent = dialog.getByRole('button', { name: 'Delete Event' });
            await expect(update).toBeEnabled();

            await dialog.locator('input[type="file"]').setInputFiles({
                name: 'slow-upload.png',
                mimeType: 'image/png',
                buffer: Buffer.from(
                    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
                    'base64',
                ),
            });
            await expect(dialog.getByText('Uploading…')).toBeVisible();
            // A save now would wait for the upload, then send events built without the file, dropping its link
            await expect(update).toBeDisabled();
            await expect(deleteEvent).toBeDisabled();

            release();
            await expect(page.getByText('File attached.')).toBeVisible();
            await expect(update).toBeEnabled();
            await update.click();
            await expect(page.getByText('Event updated.')).toBeVisible();

            const person = await getJson(request, `/people/${ownId}`);
            const birth = (person.events as Array<{ type: string; assets: string[] }>).find(e => e.type === 'birth');
            expect(birth?.assets).toHaveLength(1);
            expect(birth?.assets[0]).toMatch(/^slow-upload/);
        } finally {
            release();
            await page.unroute('**/api/people/*/events/*/media');
            const person = await getJson(request, `/people/${ownId}`);
            for (const asset of person.assets as string[]) {
                await request.delete(`${API}/people/${ownId}/media/${asset}?permanent=true`);
            }
            await request.delete(`${API}/people/${ownId}`);
        }
    });

    /** A 1×1 PNG for event-media uploads. */
    const tinyPng = (name: string) => ({
        name,
        mimeType: 'image/png',
        buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
            'base64',
        ),
    });

    async function deletePersonAndMedia(request: APIRequestContext, id: string) {
        const res = await request.get(`${API}/people/${id}`);
        if (res.ok()) {
            for (const asset of (await res.json()).assets as string[]) {
                await request.delete(`${API}/people/${id}/media/${asset}?permanent=true`);
            }
        }
        await request.delete(`${API}/people/${id}`);
    }

    test('event dialog: an upload that finishes after switching events stays on the event it was for', async ({ page, request }) => {
        const res = await request.post(`${API}/people`, {
            data: {
                names: [{ first: 'Switch', last: 'Events', primary: true }], sex: 'U',
                events: [{ type: 'birth', date: '1900' }, { type: 'death', date: '1980' }],
            },
        });
        const ownId = (await res.json()).id as string;
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route('**/api/people/*/events/*/media', async route => {
            await held;
            await route.continue().catch(() => {});
        });
        try {
            await page.goto(`/people/${ownId}`);
            await page.getByTitle('Edit birth event').click();
            const dialog = page.getByRole('dialog');
            await dialog.locator('input[type="file"]').setInputFiles(tinyPng('switch-upload.png'));
            await expect(dialog.getByText('Uploading…')).toBeVisible();
            await dialog.getByRole('button', { name: 'Cancel' }).click();
            await expect(dialog).toBeHidden();

            await page.getByTitle('Edit death event').click();
            const update = dialog.getByRole('button', { name: 'Update' });
            // Any save built from the cached events now would drop the upload from the birth event
            await expect(update).toBeDisabled();
            release();
            await expect(page.getByText('File attached.')).toBeVisible();
            await expect(update).toBeEnabled();
            await expect(dialog.locator('img[alt^="switch-upload"]')).toHaveCount(0);
            await update.click();
            await expect(page.getByText('Event updated.')).toBeVisible();

            const person = await getJson(request, `/people/${ownId}`);
            const events = person.events as Array<{ type: string; assets: string[] }>;
            expect(events.find(e => e.type === 'death')?.assets).toEqual([]);
            expect(events.find(e => e.type === 'birth')?.assets).toEqual([expect.stringMatching(/^switch-upload/)]);
        } finally {
            release();
            await page.unroute('**/api/people/*/events/*/media');
            await deletePersonAndMedia(request, ownId);
        }
    });

    test('event dialog: reopening an event right after its upload, before the person refetches, keeps the file', async ({ page, request }) => {
        const res = await request.post(`${API}/people`, {
            data: {
                names: [{ first: 'Stale', last: 'Refetch', primary: true }], sex: 'U',
                events: [{ type: 'birth', date: '1900' }],
            },
        });
        const ownId = (await res.json()).id as string;
        // Hold the person refetch that follows the upload, so the cache still has the pre-upload events
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const isPersonGet = (url: URL) => url.pathname === `/api/people/${ownId}`;
        try {
            await page.goto(`/people/${ownId}`);
            await page.getByTitle('Edit birth event').click();
            const dialog = page.getByRole('dialog');
            await page.route(isPersonGet, async route => {
                if (route.request().method() !== 'GET') return route.fallback();
                await held;
                await route.continue().catch(() => {});
            });
            await dialog.locator('input[type="file"]').setInputFiles(tinyPng('refetch-upload.png'));
            await expect(page.getByText('File attached.')).toBeVisible();
            await dialog.getByRole('button', { name: 'Cancel' }).click();
            await expect(dialog).toBeHidden();

            await page.getByTitle('Edit birth event').click();
            await expect(dialog.locator('img[alt^="refetch-upload"]')).toHaveCount(1);
            await dialog.getByRole('button', { name: 'Update' }).click();
            await expect(page.getByText('Event updated.')).toBeVisible();

            const person = await getJson(request, `/people/${ownId}`);
            const birth = (person.events as Array<{ type: string; assets: string[] }>).find(e => e.type === 'birth');
            expect(birth?.assets).toEqual([expect.stringMatching(/^refetch-upload/)]);
        } finally {
            release();
            await page.unroute(isPersonGet);
            await deletePersonAndMedia(request, ownId);
        }
    });

    test('notebook save after someone else saved keeps the editor open and offers Overwrite', async ({ page, request }) => {
        const res = await request.post(`${API}/people`, {
            data: { names: [{ first: 'Shared', last: 'Notebook', primary: true }], sex: 'U' },
        });
        personId = (await res.json()).id as string;

        await page.goto(`/people/${personId}`);
        await page.getByRole('tab', { name: 'Notebook' }).click();
        await page.getByRole('button', { name: 'Edit' }).click();

        await saveAsSomeoneElse(request, `/people/${personId}`, { scrapbook_md: 'Their notes' });

        const editor = page.locator('[contenteditable="true"]').first();
        await editor.click();
        await page.keyboard.type('My notes');
        await page.getByRole('button', { name: 'Save' }).click();

        const dialog = page.getByTestId('conflict-dialog');
        await expect(dialog).toBeVisible({ timeout: 10_000 });
        await expect(dialog.getByLabel('Their version')).toHaveValue('Their notes');
        await expect(dialog.getByLabel('Your version')).toHaveValue(/My notes/);
        expect((await getJson(request, `/people/${personId}`)).scrapbook_md).toBe('Their notes');

        // Closing keeps my text in the open editor
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(editor).toContainText('My notes');

        await page.getByRole('button', { name: 'Save' }).click();
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Overwrite with mine' }).click();
        await expect.poll(async () => (await getJson(request, `/people/${personId}`)).scrapbook_md, { timeout: 10_000 })
            .toContain('My notes');
        await expect(page.getByRole('button', { name: 'Edit' })).toBeVisible();
    });
});
