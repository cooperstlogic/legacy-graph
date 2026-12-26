import { test, expect, type APIRequestContext, type Page, type Route } from '@playwright/test';

// A new story whose creation reaches the server, but whose answer is lost (SPECIFICATION.md §5.5):
// it is made once, and Discard leaves nothing behind. Against the real server.

const editorOf = (page: Page) => page.locator('[contenteditable="true"]').first();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const failed = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first();
const discard = async (page: Page) => {
    await button(page, 'Discard').click();
    await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard', exact: true }).click();
};

const pastePhoto = (page: Page) => editorOf(page).evaluate((element) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))], 'photo.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
});

let word = '';
let ids = new Set<string>();
test.beforeEach(() => { word = `Lostanswer${Date.now()}`; ids = new Set(); });
test.afterEach(async ({ request }) => { for (const id of ids) await request.delete(`/api/stories/${id}`); });

/** The stories on the server with this test's word in the title. */
async function stories(request: APIRequestContext) {
    const { stories: found } = await (await request.get(`/api/stories?q=${word}`)).json() as { stories: Array<{ id: string }> };
    found.forEach(s => ids.add(s.id));
    return Promise.all(found.map(async s => (await request.get(`/api/stories/${s.id}`)).json() as Promise<{ id: string; content: string; _version: string; metadata: { title: string } }>));
}

/** While `lose` is on, a creation reaches the server and the connection breaks before the answer. */
async function lossy(page: Page) {
    const net = { lose: true, creates: 0, lost: 0 };
    await page.route(url => url.pathname === '/api/stories', async (route: Route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        net.creates++;
        if (!net.lose) return route.fallback();
        await route.fetch();
        net.lost++;
        return route.abort('connectionreset');
    });
    return net;
}

async function start(page: Page, typed = 'One ') {
    await page.goto('/stories/new');
    await page.getByPlaceholder('Story title…').fill(`${word} first`);
    await editorOf(page).click();
    await page.keyboard.type(typed);
}

test('is made once by auto-save and Create, with the text and title as they are now', async ({ page, request }) => {
    const net = await lossy(page);
    await start(page);
    await expect.poll(() => net.lost, { timeout: 10_000 }).toBe(1);
    await expect(failed(page, 'Failed to save story')).toBeVisible();
    // Lost once more, with other text
    await page.keyboard.type('Two ');
    await expect.poll(() => net.lost, { timeout: 10_000 }).toBe(2);
    net.lose = false;
    await page.keyboard.type('Three ');
    await page.getByPlaceholder('Story title…').fill(`${word} renamed`);
    await button(page, 'Create').click();
    await expect(button(page, 'Edit Story')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const made = await stories(request);
    expect(made.map(s => s.metadata.title)).toEqual([`${word} renamed`]);
    expect(made[0].content).toContain('One Two Three');
    expect(new URL(page.url()).pathname).toBe(`/stories/${made[0].id}`);
});

test('is made once by a retry with nothing changed', async ({ page, request }) => {
    const net = await lossy(page);
    await start(page);
    await button(page, 'Create').click();
    await expect(failed(page, 'Failed to save story')).toBeVisible();
    net.lose = false;
    await button(page, 'Create').click();
    await expect(button(page, 'Edit Story')).toBeVisible();
    expect(await stories(request)).toHaveLength(1);
});

test('is made once when a photo is what makes it', async ({ page, request }) => {
    const net = await lossy(page);
    const paste = () => pastePhoto(page);
    await page.goto('/stories/new');
    await page.getByPlaceholder('Story title…').fill(`${word} photo`);
    await editorOf(page).click();
    await paste();
    await expect(failed(page, 'Failed to upload photo')).toBeVisible();
    net.lose = false;
    await editorOf(page).click();
    await page.keyboard.type('Words ');
    await paste();
    await expect(editorOf(page).locator('img[src^="/assets/"]')).toBeVisible();
    await button(page, 'Create').click();
    await expect(button(page, 'Edit Story')).toBeVisible();
    const made = await stories(request);
    expect(made).toHaveLength(1);
    expect(made[0].content).toContain('Words');
    expect(made[0].content).toContain('/assets/');
});

for (const how of ['Discard', 'leaving the page'] as const) {
    test(`leaves nothing behind after ${how}`, async ({ page, request }) => {
        const net = await lossy(page);
        await start(page);
        await expect.poll(() => net.lost, { timeout: 10_000 }).toBe(1);
        await expect(failed(page, 'Failed to save story')).toBeVisible();
        expect(await stories(request)).toHaveLength(1);
        if (how === 'Discard') await discard(page);
        else {
            await page.getByRole('link', { name: 'Back to Stories' }).click();
            await page.getByRole('dialog', { name: 'Discard changes?' }).getByRole('button', { name: 'Discard', exact: true }).click();
        }
        await page.waitForURL(/\/stories$/);
        await expect.poll(async () => (await stories(request)).length).toBe(0);
        expect(net.creates).toBe(1);
    });
}

test('a Discard that cannot delete the draft says so and can be tried again', async ({ page, request }) => {
    const net = await lossy(page);
    await start(page);
    await expect.poll(() => net.lost, { timeout: 10_000 }).toBe(1);
    await expect(failed(page, 'Failed to save story')).toBeVisible();
    let refuse = true;
    await page.route(url => url.pathname.startsWith('/api/stories/'), route =>
        refuse && route.request().method() === 'DELETE' ? route.abort('connectionreset') : route.fallback());
    await discard(page);
    await expect(failed(page, 'Failed to discard changes')).toBeVisible();
    await expect(editorOf(page)).toContainText('One');
    refuse = false;
    await discard(page);
    await page.waitForURL(/\/stories$/);
    await expect.poll(async () => (await stories(request)).length).toBe(0);
});

test('a draft that is gone, by a Discard whose answer was lost, is made again when the user goes on', async ({ page, request }) => {
    await start(page);
    await expect.poll(async () => (await stories(request)).length, { timeout: 10_000 }).toBe(1);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    let lose = true;
    await page.route(url => url.pathname.startsWith('/api/stories/'), async (route) => {
        if (!lose || route.request().method() !== 'DELETE') return route.fallback();
        await route.fetch();
        return route.abort('connectionreset');
    });
    await discard(page);
    await expect(failed(page, 'Failed to discard changes')).toBeVisible();
    expect(await stories(request)).toHaveLength(0);
    lose = false;
    await editorOf(page).click();
    await page.keyboard.type('Two ');
    await button(page, 'Create').click();
    await expect(button(page, 'Edit Story')).toBeVisible();
    const made = await stories(request);
    expect(made).toHaveLength(1);
    expect(made[0].content).toContain('One');
    expect(made[0].content).toContain('Two');
});

test("someone else's change to it before the retry is not overwritten", async ({ page, request }) => {
    const net = await lossy(page);
    await start(page);
    await expect.poll(() => net.lost, { timeout: 10_000 }).toBe(1);
    await expect(failed(page, 'Failed to save story')).toBeVisible();
    const [made] = await stories(request);
    await request.put(`/api/stories/${made.id}`, { data: { content: 'Their text' }, headers: { 'If-Match': `"${made._version}"` } });
    net.lose = false;
    await button(page, 'Create').click();
    const conflict = page.getByRole('dialog', { name: 'Someone else changed this story' });
    await expect(conflict).toBeVisible();
    await expect(conflict.getByLabel('Their version')).toHaveValue(/Their text/);
    expect((await stories(request)).map(s => s.content)).toEqual(['Their text']);
    await conflict.getByRole('button', { name: 'Overwrite with mine' }).click();
    await expect(button(page, 'Edit Story')).toBeVisible();
    expect((await stories(request)).map(s => s.content.trim())).toEqual(['One']);
});

for (const status of [500, 503]) {
    test(`is saved with the newest text when an earlier try reached the server but was answered ${status}`, async ({ page, request }) => {
        let fail = true;
        await page.route(url => url.pathname === '/api/stories', async (route) => {
            if (!fail || route.request().method() !== 'POST') return route.fallback();
            await route.fetch();
            return route.fulfill({ status, json: { error: 'Try later' } });
        });
        await start(page);
        await button(page, 'Create').click();
        await expect(failed(page, 'Failed to save story')).toBeVisible();
        fail = false;
        await editorOf(page).click();
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.type('Newer ');
        await button(page, 'Create').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        const made = await stories(request);
        expect(made).toHaveLength(1);
        expect(made[0].content).toContain('Newer');
    });
}

test('what comes back from an earlier try nobody knows of is not taken for what was just sent', async ({ page, request }) => {
    // Refused as far as the page can tell, yet made
    let refuse = true;
    await page.route(url => url.pathname === '/api/stories', async (route) => {
        if (!refuse || route.request().method() !== 'POST') return route.fallback();
        await route.fetch();
        return route.fulfill({ status: 400, json: { error: 'Refused' } });
    });
    await start(page);
    await button(page, 'Create').click();
    await expect(failed(page, 'Failed to save story')).toBeVisible();
    refuse = false;
    await editorOf(page).click();
    await page.keyboard.type('Newer ');
    await button(page, 'Create').click();
    await expect(page.getByRole('dialog', { name: 'Someone else changed this story' })).toBeVisible();
    expect(await stories(request)).toHaveLength(1);
});

for (const what of ['typing', 'a photo'] as const) {
    test(`${what} during a slow Discard does not bring the draft back`, async ({ page, request }) => {
        await start(page);
        await expect.poll(async () => (await stories(request)).length, { timeout: 10_000 }).toBe(1);
        await expect(page.getByText('Saved', { exact: true })).toBeVisible();
        let answer = () => {};
        const held = new Promise<void>((resolve) => { answer = resolve; });
        let deleted = false;
        await page.route(url => url.pathname.startsWith('/api/stories/created/'), async (route) => {
            const response = await route.fetch();
            deleted = true;
            await held;
            return route.fulfill({ response });
        });
        let writes = 0;
        page.on('request', r => { if (['POST', 'PUT'].includes(r.method()) && new URL(r.url()).pathname.startsWith('/api/stories')) writes++; });
        await discard(page);
        await expect.poll(() => deleted).toBe(true);
        await editorOf(page).click();
        if (what === 'typing') await page.keyboard.type('Two ');
        else await pastePhoto(page);
        // Longer than auto-save waits
        await page.waitForTimeout(4000);
        expect(writes).toBe(0);
        answer();
        await page.waitForURL(/\/stories$/);
        await expect(page.getByRole('heading', { name: 'Stories' })).toBeVisible();
        expect(await stories(request)).toHaveLength(0);
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Failed' })).toHaveCount(0);
    });
}

test('what was typed during a Discard that then fails is saved', async ({ page, request }) => {
    await start(page);
    await expect.poll(async () => (await stories(request)).length, { timeout: 10_000 }).toBe(1);
    let answer = () => {};
    const held = new Promise<void>((resolve) => { answer = resolve; });
    await page.route(url => url.pathname.startsWith('/api/stories/created/'), async (route) => {
        await held;
        return route.fulfill({ status: 500, json: { error: 'Try later' } });
    }, { times: 1 });
    await discard(page);
    await editorOf(page).click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('Two ');
    answer();
    await expect(failed(page, 'Failed to discard changes')).toBeVisible();
    await expect.poll(async () => (await stories(request))[0]?.content, { timeout: 10_000 }).toContain('Two');
});

test('a creation refused for a reason needs no server to discard, and the next new story is another', async ({ page, request }) => {
    let refuse = true;
    await page.route(url => url.pathname === '/api/stories', route => refuse && route.request().method() === 'POST'
        ? route.fulfill({ status: 400, json: { error: 'Invalid story data' } }) : route.fallback());
    await page.route(url => url.pathname.startsWith('/api/stories/created/'), route => route.abort('connectionreset'));
    await start(page);
    await button(page, 'Create').click();
    await expect(failed(page, 'Failed to save story')).toBeVisible();
    await discard(page);
    await page.waitForURL(/\/stories$/);
    refuse = false;
    for (let i = 0; i < 2; i++) {
        await start(page);
        await button(page, 'Create').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
    }
    expect(await stories(request)).toHaveLength(2);
});
