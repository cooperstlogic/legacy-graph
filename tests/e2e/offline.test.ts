import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';

// Writes while the browser reports being offline (SPECIFICATION.md §5.5): each fails at once and
// says so, what was typed stays, and it works again once online. Against the real server, with
// `setOffline`: an aborted request, or one a test answers, doesn't show the browser as offline.

const PNG = {
    name: 'pixel.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
};
const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: true });
const toastWith = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first();
const editorOf = (page: Page) => page.locator('[contenteditable="true"]').first();
const status = (page: Page, text: 'Saved' | 'Unsaved') => expect(page.getByText(text, { exact: true })).toBeVisible({ timeout: 10_000 });
const discard = async (page: Page) => {
    await button(page, 'Discard').click();
    await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
};

const cleanUp: string[] = [];
test.afterAll(async ({ request }) => {
    for (const path of cleanUp) await request.delete(path);
});

async function make(request: APIRequestContext, kind: 'stories' | 'people', data: object) {
    const res = await request.post(`/api/${kind}`, { data });
    expect(res.ok()).toBeTruthy();
    const { id } = await res.json() as { id: string };
    cleanUp.push(`/api/${kind}/${id}`);
    return id;
}
const makePerson = (request: APIRequestContext, more: object = {}) =>
    make(request, 'people', { names: [{ first: 'Offline', last: 'Tester', primary: true }], sex: 'F', ...more });
const get = async (request: APIRequestContext, path: string) => (await request.get(path)).json();

test.describe('a story', () => {
    let id: string;
    const content = async (request: APIRequestContext) => (await get(request, `/api/stories/${id}`)).content as string;
    test.beforeEach(async ({ page, request }) => {
        id = await make(request, 'stories', { title: 'Offline story', content: 'Old text' });
        await page.goto(`/stories/${id}?mode=edit`);
        await expect(editorOf(page)).toContainText('Old text');
        await editorOf(page).click();
    });

    test('a Discard while offline says so, stays usable and loses nothing typed after it', async ({ page, context, request }) => {
        await page.keyboard.type('Mine ');
        await expect.poll(() => content(request), { timeout: 10_000 }).toContain('Mine');
        await status(page, 'Saved');
        await context.setOffline(true);
        await discard(page);
        await expect(toastWith(page, 'Failed to discard changes')).toBeVisible();
        await expect(button(page, 'Discard')).toBeEnabled();
        await expect(button(page, 'Save')).toBeEnabled();
        await editorOf(page).click();
        await page.keyboard.type('More ');
        await expect(toastWith(page, 'Failed to save story')).toBeVisible({ timeout: 10_000 });

        // Back online, auto-save goes on by itself
        await context.setOffline(false);
        await expect.poll(() => content(request), { timeout: 10_000 }).toContain('More');
        await status(page, 'Saved');
        await expect(editorOf(page)).toContainText('More');
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(async () => (await content(request)).trim()).toBe('Old text');
    });

    test('a Save while offline says so, and leaving asks instead of hanging', async ({ page, context, request }) => {
        await context.setOffline(true);
        await page.keyboard.type('Mine ');
        await button(page, 'Save').click();
        await expect(toastWith(page, 'Failed to save story')).toBeVisible();
        await page.getByRole('link', { name: 'Back to Stories' }).click();
        const asked = page.getByRole('dialog', { name: 'Discard changes?' });
        await expect(asked).toBeVisible();
        await page.keyboard.press('Escape');
        await context.setOffline(false);
        await button(page, 'Save').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(await content(request)).toContain('Mine');
    });

    test('adding and removing a photo while offline say so and change nothing', async ({ page, context, request }) => {
        await request.put(`/api/stories/${id}/media`, { multipart: { file: PNG } });
        await page.goto(`/stories/${id}?mode=edit`);
        const photos = page.locator('[data-scroll-x] img');
        await expect(photos).toHaveCount(1);
        await context.setOffline(true);
        await page.locator('[data-scroll-x] > div').hover();
        await button(page, 'Remove photo').click();
        await button(page.getByRole('dialog', { name: 'Remove photo?' }), 'Remove from story').click();
        await expect(toastWith(page, 'Failed to remove photo')).toBeVisible();
        await expect(photos).toHaveCount(1);

        await editorOf(page).evaluate((element) => {
            const data = new DataTransfer();
            data.items.add(new File(['x'], 'photo.png', { type: 'image/png' }));
            element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        });
        await expect(toastWith(page, 'Failed to upload photo')).toBeVisible();
        await expect(button(page, 'Save')).toBeEnabled();
    });

    test('deleting it while offline says so', async ({ page, context, request }) => {
        await context.setOffline(true);
        await button(page, 'Delete').click();
        await button(page.getByRole('dialog'), 'Delete').click();
        await expect(toastWith(page, 'Failed to delete story')).toBeVisible();
        expect(await content(request)).toContain('Old text');
    });
});

test('a new story written while offline is made once back online', async ({ page, context, request }) => {
    const title = `Offline new story ${Date.now()}`;
    const found = async () => (await get(request, `/api/stories?q=${encodeURIComponent(title)}`)).stories as Array<{ id: string }>;
    await page.goto('/stories/new');
    await editorOf(page).click();
    await context.setOffline(true);
    await page.getByPlaceholder('Story title…').fill(title);
    await editorOf(page).click();
    await page.keyboard.type('Some words');
    await expect(toastWith(page, 'Failed to save story')).toBeVisible({ timeout: 10_000 });
    await button(page, 'Create').click();
    await expect(button(page, 'Create')).toBeEnabled();
    await context.setOffline(false);
    await expect.poll(async () => (await found()).length, { timeout: 10_000 }).toBe(1);
    await status(page, 'Saved');

    // Its Discard needs the server too
    await context.setOffline(true);
    await discard(page);
    await expect(toastWith(page, 'Failed to discard changes')).toBeVisible();
    await expect(editorOf(page)).toContainText('Some words');
    await context.setOffline(false);
    await discard(page);
    await page.waitForURL(/\/stories$/);
    expect(await found()).toEqual([]);
});

test.describe('a person', () => {
    test('the notebook keeps its text and can be saved again', async ({ page, context, request }) => {
        const id = await makePerson(request);
        await page.goto(`/people/${id}`);
        await page.getByRole('tab', { name: 'Notebook' }).click();
        await button(page, 'Edit').click();
        await editorOf(page).click();
        await page.keyboard.type('Notes typed offline');
        await context.setOffline(true);
        await button(page, 'Save').click();
        await expect(toastWith(page, 'Failed to save notebook')).toBeVisible();
        await expect(editorOf(page)).toContainText('Notes typed offline');
        await context.setOffline(false);
        await button(page, 'Save').click();
        await expect(button(page, 'Edit')).toBeVisible();
        expect((await get(request, `/api/people/${id}`)).scrapbook_md).toContain('Notes typed offline');
    });

    test('the event editor stays open with what was typed, and keeps a photo it could not delete', async ({ page, context, request }) => {
        const id = await makePerson(request, { events: [{ id: 'evt-offline', type: 'occupation', date: '1901', sort_date: '1901-01-01', title: 'Miller' }] });
        await request.put(`/api/people/${id}/events/evt-offline/media`, { multipart: { file: PNG } });
        await page.goto(`/people/${id}`);
        await page.getByRole('button', { name: /Occupation/ }).first().click();
        const editor = page.getByRole('dialog', { name: 'Edit Event' });
        await editor.getByPlaceholder('Job title').fill('Head miller');
        await context.setOffline(true);
        await button(editor, 'Update').click();
        await expect(toastWith(page, 'Failed to save event')).toBeVisible();
        await expect(editor.getByPlaceholder('Job title')).toHaveValue('Head miller');

        await editor.locator('input[type=file]').setInputFiles(PNG);
        await expect(toastWith(page, 'Upload failed')).toBeVisible();

        const photos = editor.locator('img[src^="/assets/"]');
        await expect(photos).toHaveCount(1);
        await photos.click();
        await page.getByTestId('lightbox-details').getByRole('button', { name: /^Delete asset/ }).click();
        await button(page.getByRole('dialog').last(), 'Delete asset').click();
        await expect(toastWith(page, 'Failed to delete asset')).toBeVisible();
        await expect(photos).toHaveCount(1);

        await context.setOffline(false);
        await button(editor, 'Update').click();
        await expect(editor).toHaveCount(0);
        const [event] = (await get(request, `/api/people/${id}`)).events;
        expect(event.title).toBe('Head miller');
        expect(event.assets).toHaveLength(1);
    });

    test('a photo that could not be deleted does not turn up on another new event', async ({ page, request }) => {
        const id = await makePerson(request);
        const { assets: [filename] } = await (await request.put(`/api/people/${id}/media`, { multipart: { file: PNG } })).json() as { assets: string[] };
        let fail = () => {};
        const held = new Promise<void>((resolve) => { fail = resolve; });
        await page.route(url => url.pathname.startsWith('/api/assets/'), async (route) => {
            if (route.request().method() !== 'DELETE') return route.fallback();
            await held;
            return route.abort('connectionreset');
        });
        await page.goto(`/people/${id}`);
        const editor = page.getByRole('dialog', { name: 'Add Event' });
        const photos = editor.locator('img[src^="/assets/"]');
        await button(page, 'Add Event').click();
        await button(editor, 'Link existing').click();
        const picker = page.getByRole('dialog').last();
        await picker.locator(`img[src*="${filename}"]`).first().click();
        await button(picker, 'Link 1 asset').click();
        await expect(photos).toHaveCount(1);
        await photos.click();
        await page.getByTestId('lightbox-details').getByRole('button', { name: /^Delete asset/ }).click();
        await button(page.getByRole('dialog').last(), 'Delete asset').click();
        await expect(photos).toHaveCount(0);
        await button(editor, 'Cancel').click();
        await expect(editor).toHaveCount(0);
        await button(page, 'Add Event').click();
        await expect(editor).toBeVisible();
        fail();
        await expect(toastWith(page, 'Failed to delete asset')).toBeVisible();
        await expect(photos).toHaveCount(0);
    });

    test('a parent that could not be added can be added again', async ({ page, context, request }) => {
        const unique = `Zebulonia${Date.now()}`;
        const parent = await makePerson(request, { names: [{ first: unique, last: 'Parent', primary: true }] });
        const id = await makePerson(request);
        await page.goto(`/people/${id}`);
        await button(page, 'Manage Relationships').click();
        const editor = page.getByRole('dialog');
        await editor.getByRole('tab', { name: /^Paren/ }).click();
        await editor.getByPlaceholder(/^Search/).fill(unique);
        await editor.getByRole('button', { name: new RegExp(unique) }).first().click();
        await context.setOffline(true);
        await button(editor, /^(Add|Link) Parent$/i).click();
        await expect(toastWith(page, 'Failed to add parent')).toBeVisible();
        await context.setOffline(false);
        await button(editor, /^(Add|Link) Parent$/i).click();
        await expect(editor).toHaveCount(0);
        expect((await get(request, `/api/people/${id}`)).relationships.parents[0].id).toBe(parent);
    });

    test('creating one while offline says so', async ({ page, context }) => {
        await page.goto('/people');
        await button(page, 'New Person').click();
        const editor = page.getByRole('dialog', { name: 'Create Person' });
        await editor.getByRole('textbox').first().fill('Nobody');
        await context.setOffline(true);
        await button(editor, /^Create/).click();
        await expect(toastWith(page, 'Failed to create person')).toBeVisible();
        await expect(editor.getByRole('textbox').first()).toHaveValue('Nobody');
        await expect(button(editor, /^Create/)).toBeEnabled();
    });
});

test('an upload to the gallery while offline keeps the files to send again', async ({ page, context }) => {
    await page.goto('/assets');
    await button(page, 'Upload').click();
    const upload = page.getByRole('dialog', { name: 'Upload Files' });
    await upload.locator('input[type=file]').setInputFiles(PNG);
    await context.setOffline(true);
    await button(upload, /^Upload \(1 file\)$/).click();
    await expect(page.locator('[data-sonner-toast]').first()).toContainText("Can't reach the server");
    await expect(button(upload, /^Upload \(1 file\)$/)).toBeEnabled();
});

const NO_SERVER = "Can't reach the server. Check your connection and try again.";

test('settings say that the server can\'t be reached', async ({ page, context }) => {
    await page.goto('/settings');
    await page.getByRole('button', { name: /New Snapshot/i }).click();
    const snapshot = page.getByRole('dialog', { name: 'New Snapshot' });
    await snapshot.getByRole('textbox').first().fill('offline-snapshot');
    await context.setOffline(true);
    await button(snapshot, /^Create/).click();
    await expect(snapshot.getByText(NO_SERVER)).toBeVisible();
    await expect(button(snapshot, /^Create/)).toBeEnabled();
});

test.describe('signing in and out', () => {
    // The session's answer is faked (this server has no logins); the writes meet no network
    const session = (page: Page, username: string | null) => page.route(url => url.pathname === '/api/auth/session', route => route.fulfill({ json: {
        authEnabled: true, username, role: username && 'admin', guestAccess: false, sessionExpired: false,
    } }));

    test('a sign-out that fails says so and does not look signed out', async ({ page, context }) => {
        await session(page, 'tester');
        await page.route(url => url.pathname === '/api/users', route => route.request().method() !== 'GET' ? route.continue() : route.fulfill({ json: { users: [{ username: 'tester', role: 'admin', email: null }] } }));
        await page.goto('/settings');
        const account = page.getByRole('region', { name: 'Account' });
        await expect(button(page, 'Add user')).toBeVisible();
        await context.setOffline(true);
        await button(account, 'Sign out').click();
        await expect(toastWith(page, 'Failed to sign out. You are still signed in.')).toBeVisible();
        await expect(account).toBeVisible();
        await expect(button(account, 'Sign out')).toBeEnabled();

        // Accounts and passwords say why
        await account.getByLabel('Current password').fill('old-password-1');
        await account.getByLabel('New password', { exact: true }).fill('new-password-1');
        await account.getByLabel('Repeat new password').fill('new-password-1');
        await button(account, 'Change password').click();
        await expect(account.getByText(NO_SERVER)).toBeVisible();
        await button(page, 'Add user').click();
        const add = page.getByRole('dialog', { name: 'Add user' });
        await add.getByLabel('Username').fill('someone');
        await add.getByLabel('Password').fill('a-password-1');
        await button(add, 'Add user').click();
        await expect(add.getByText(NO_SERVER)).toBeVisible();
    });

    test('a sign-in says why it failed', async ({ page, context }) => {
        await session(page, null);
        await page.goto('/settings');
        await page.getByLabel('Username').fill('tester');
        await page.getByLabel('Password').fill('a-password-1');
        await context.setOffline(true);
        await button(page, 'Sign in').click();
        await expect(page.getByText(NO_SERVER)).toBeVisible();
        await expect(button(page, 'Sign in')).toBeEnabled();
    });
});
