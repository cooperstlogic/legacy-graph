import { test, expect, type Page } from '@playwright/test';

/**
 * Stored XSS (PROGRESS.md Phase 5.9 item 10). On a shared instance one editor's
 * Markdown is rendered for every other user, so nothing in a story body or a
 * scrapbook may run script: raw HTML stays text, and links and images never
 * carry a script-capable URL.
 *
 * Every payload calls window.__xss(tag); the init script records the calls.
 */
const PAYLOAD = [
    'Raw HTML follows.',
    '',
    '<img src="x" onerror="window.__xss(\'img-onerror\')">',
    '',
    '<script>window.__xss(\'script\')</script>',
    '',
    '<svg onload="window.__xss(\'svg-onload\')"></svg>',
    '',
    '<iframe src="javascript:window.__xss(\'iframe\')"></iframe>',
    '',
    'Inline <b onmouseover="window.__xss(\'inline-html\')">bold</b> text.',
    '',
    '[js link](javascript:window.__xss(\'js-link\'))',
    '',
    '[mixed-case link](JaVaScRiPt:window.__xss(\'js-link-case\'))',
    '',
    '[data link](data:text/html,<script>parent.__xss(\'data-link\')</script>)',
    '',
    '![js image](javascript:window.__xss(\'js-image\'))',
    '',
    // Angle brackets allow spaces, so this is a valid image whose src tries to break out of the attribute.
    '![quote image](<x" onerror="window.__xss(\'quote-image\')>)',
    '',
    `![svg image](data:image/svg+xml;base64,${Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" onload="parent.__xss(\'svg-image\')"/>',
    ).toString('base64')})`,
].join('\n');

const UNSAFE_URL = /^\s*(javascript|vbscript|data):/i;

async function trackXss(page: Page) {
    await page.addInitScript(() => {
        const w = window as unknown as { __xssHits: string[]; __xss: (tag: string) => void };
        w.__xssHits = [];
        w.__xss = (tag: string) => { w.__xssHits.push(tag); };
    });
    const dialogs: string[] = [];
    page.on('dialog', (d) => { dialogs.push(d.message()); void d.dismiss(); });
    return dialogs;
}

/**
 * Assert the rendered Markdown holds no live HTML, no script-capable link or
 * image URL, and that no payload ran. Links are not clicked: Milkdown empties
 * an unsafe href, and clicking `href=""` would only reload the page.
 */
async function assertInert(page: Page, dialogs: string[]) {
    const editor = page.locator('.milkdown-crepe-wrapper').first();
    await expect(editor).toContainText('Raw HTML follows.');
    // Every image payload renders as an image block; let their sources resolve and load.
    await expect(editor.locator('.milkdown-image-block')).toHaveCount(3);
    await page.waitForLoadState('networkidle');

    // Raw HTML must not become live elements or handlers.
    expect(await editor.locator('script, iframe, object, embed, svg[onload]').count()).toBe(0);
    expect(await editor.locator('[onerror], [onload], [onmouseover], [onclick]').count()).toBe(0);

    // No link or image may point at a script-capable URL.
    const urls = await editor.evaluate((root) => [
        ...Array.from(root.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? ''),
        ...Array.from(root.querySelectorAll('img')).map((i) => i.getAttribute('src') ?? ''),
    ]);
    expect(urls.filter((u) => UNSAFE_URL.test(u))).toEqual([]);

    // An <img> never runs script from an SVG, so the payloads above can't fail on
    // execution alone: pin the filter itself. No image source may be an SVG document,
    // and no image block may keep a javascript:/data: source.
    const imgSrcs = await editor.locator('.milkdown-image-block img').evaluateAll(
        (imgs) => imgs.map((i) => i.getAttribute('src') ?? ''),
    );
    expect(imgSrcs.filter((u) => /svg/i.test(u) || UNSAFE_URL.test(u))).toEqual([]);

    expect(await page.evaluate(() => (window as unknown as { __xssHits: string[] }).__xssHits)).toEqual([]);
    expect(dialogs).toEqual([]);
}

test.describe('Stored XSS in user-written Markdown', () => {
    let storyId: string | undefined;
    let personId: string | undefined;

    test.beforeAll(async ({ request }) => {
        const story = await request.post('http://localhost:3000/api/stories', {
            data: { title: 'E2E XSS Story', content: PAYLOAD },
        });
        expect(story.ok()).toBeTruthy();
        storyId = (await story.json()).id;

        const person = await request.post('http://localhost:3000/api/people', {
            data: { names: [{ first: 'Xss', last: 'Testperson', primary: true }], sex: 'U' },
        });
        expect(person.ok()).toBeTruthy();
        personId = (await person.json()).id;
        const put = await request.put(`http://localhost:3000/api/people/${personId}`, {
            data: { scrapbook_md: PAYLOAD },
        });
        expect(put.ok()).toBeTruthy();
    });

    test.afterAll(async ({ request }) => {
        if (storyId) await request.delete(`http://localhost:3000/api/stories/${storyId}`);
        if (personId) await request.delete(`http://localhost:3000/api/people/${personId}`);
    });

    test('a story body runs no script when read', async ({ page }) => {
        const dialogs = await trackXss(page);
        await page.goto(`/stories/${storyId}`);
        await assertInert(page, dialogs);
    });

    test('a story body runs no script in the editor', async ({ page }) => {
        const dialogs = await trackXss(page);
        await page.goto(`/stories/${storyId}`);
        await page.getByRole('button', { name: 'Edit Story' }).click();
        await page.waitForURL(/mode=edit/);
        await expect(page.locator('[contenteditable="true"]').first()).toBeVisible();
        await assertInert(page, dialogs);
    });

    test('a scrapbook runs no script when read', async ({ page }) => {
        const dialogs = await trackXss(page);
        await page.goto(`/people/${personId}`);
        await page.getByRole('tab', { name: 'Notebook' }).click();
        await assertInert(page, dialogs);
    });

    test('a scrapbook runs no script in the editor', async ({ page }) => {
        const dialogs = await trackXss(page);
        await page.goto(`/people/${personId}`);
        await page.getByRole('tab', { name: 'Notebook' }).click();
        await page.getByRole('button', { name: 'Edit' }).click();
        await expect(page.locator('[contenteditable="true"]').first()).toBeVisible();
        await assertInert(page, dialogs);
    });
});
