import { test, expect, type Locator, type Page, type Response } from '@playwright/test';
import { AUTH_E2E_USER } from './authFixture';
import { AUTH_BASE, signInAs } from './authSession';

// The app serves its own fonts (SPECIFICATION.md §6.1, Typography): with Google Fonts
// unreachable, pages render in Inter, Fira Code and Merriweather from the app's origin.

const GOOGLE_FONTS = /^https?:\/\/fonts\.(googleapis|gstatic)\.com\//;
const STORY = {
    title: 'The orchard ledger',
    date: '1950',
    content: '## A chapter\n\nPlain words, *slanted words* and `a code`.',
};

/** Block Google Fonts; record what the page asks it for, and every font file it loads. */
async function watchFonts(page: Page) {
    const google: string[] = [];
    const files: Response[] = [];
    page.on('request', r => { if (GOOGLE_FONTS.test(r.url())) google.push(r.url()); });
    page.on('response', r => { if (r.request().resourceType() === 'font') files.push(r); });
    await page.route(GOOGLE_FONTS, route => route.abort());
    return { google, files };
}

/** The web fonts an element's text is drawn with (a font installed on the machine doesn't count). */
async function webFontsOf(locator: Locator): Promise<string[]> {
    const page = locator.page();
    const marker = `font-${Math.random().toString(36).slice(2)}`;
    await locator.evaluate((e, m) => e.setAttribute('data-font-probe', m), marker);
    const cdp = await page.context().newCDPSession(page);
    try {
        await cdp.send('DOM.enable');
        await cdp.send('CSS.enable');
        const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
        const probed = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-font-probe="${marker}"]` });
        // A textarea draws its text in elements of the browser's own, inside its shadow root
        const { node } = await cdp.send('DOM.describeNode', { nodeId: probed.nodeId, depth: -1, pierce: true });
        const inner = node.nodeName === 'TEXTAREA' ? node.shadowRoots?.[0]?.children ?? [] : [];
        const nodeIds = inner.length > 0
            ? (await cdp.send('DOM.pushNodesByBackendIdsToFrontend', { backendNodeIds: inner.map(n => n.backendNodeId) })).nodeIds
            : [probed.nodeId];
        const found = await Promise.all(nodeIds.map(nodeId => cdp.send('CSS.getPlatformFontsForNode', { nodeId })));
        return found.flatMap(({ fonts }) => fonts.map(f => (f.isCustomFont ? f.familyName : `${f.familyName} (installed)`)));
    } finally {
        await cdp.detach();
    }
}

async function expectWebFont(locator: Locator, family: string) {
    await expect(locator).toBeVisible();
    await expect.poll(() => webFontsOf(locator), { message: `${locator} is drawn in ${family}` }).toEqual([
        expect.stringMatching(new RegExp(`^${family}\\b(?!.*installed)`)), // a file may add its style: "Merriweather Light 18pt"
    ]);
}

async function expectStoryInAppFonts(page: Page) {
    await expectWebFont(page.getByRole('heading', { level: 1, name: STORY.title }), 'Inter');
    await expectWebFont(page.getByRole('heading', { level: 2, name: STORY.title }), 'Merriweather');
    await expectWebFont(page.getByRole('heading', { level: 2, name: 'A chapter' }), 'Merriweather');
    await expectWebFont(page.locator('.ProseMirror em'), 'Inter');
    await expectWebFont(page.locator('.ProseMirror code'), 'Fira Code');
}

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeAll(async ({ request }) => {
    await expect.poll(async () => {
        const res = await request.get('/api/system/status');
        return res.ok() ? (await res.json()).hydrationState : res.status();
    }, { message: 'backend hydrated', timeout: 60_000 }).toBe('ready');
});

test('pages render in the app\'s own fonts with Google Fonts blocked', async ({ page, baseURL }) => {
    const created = await page.request.post('/api/stories', { data: STORY });
    expect(created.ok(), await created.text()).toBeTruthy();
    const { id } = await created.json();
    try {
        const { google, files } = await watchFonts(page);
        await page.goto(`/stories/${id}`);
        await expectStoryInAppFonts(page);
        // The title field while editing names its font itself
        await page.goto(`/stories/${id}?mode=edit`);
        await expectWebFont(page.getByPlaceholder('Story title…'), 'Merriweather');

        expect(google).toEqual([]);
        expect(files.length).toBeGreaterThan(0);
        for (const file of files) {
            expect(new URL(file.url()).origin).toBe(new URL(baseURL!).origin);
        }
    } finally {
        await page.request.delete(`/api/stories/${id}`);
    }
});

test('the names on the family graph use a font the app loads', async ({ page }) => {
    // Canvas text isn't in the DOM: record the fonts it is drawn with
    await page.addInitScript(() => {
        const used = new Set<string>();
        const { fillText } = CanvasRenderingContext2D.prototype;
        CanvasRenderingContext2D.prototype.fillText = function (...args) {
            used.add(this.font);
            return fillText.apply(this, args);
        };
        Object.assign(window, { canvasFonts: used });
    });
    await watchFonts(page);
    await page.goto('/');
    const labelFont = () => page.evaluate(() => {
        const used = [...(window as unknown as { canvasFonts: Set<string> }).canvasFonts];
        const family = used.map(f => /px (.+), monospace$/.exec(f)?.[1]).find(Boolean)?.replace(/["']/g, '');
        if (!family) return `no label drawn yet: ${used.join('; ')}`;
        const faces = [...document.fonts].filter(f => f.family.replace(/["']/g, '') === family);
        return faces.some(f => f.status === 'loaded') ? 'loaded' : `${family}: ${faces.length} faces, none loaded`;
    });
    await expect.poll(labelFont, { timeout: 30_000 }).toBe('loaded');
});

test.describe('production build', () => {
    test.use({ baseURL: AUTH_BASE });

    test('serves its fonts itself, as font files browsers may keep', async ({ page }) => {
        const { google, files } = await watchFonts(page);
        await signInAs(page, AUTH_E2E_USER);
        const created = await page.request.post(`${AUTH_BASE}/api/stories`, { data: STORY });
        expect(created.ok(), await created.text()).toBeTruthy();
        const { id } = await created.json();
        try {
            await page.goto(`/stories/${id}`);
            await expectStoryInAppFonts(page);

            expect(google).toEqual([]);
            expect(files.length).toBeGreaterThan(0);
            for (const file of files) {
                expect(new URL(file.url()).origin).toBe(AUTH_BASE);
                expect(file.status()).toBe(200);
                expect(file.headers()['content-type']).toBe('font/woff2');
                expect(file.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
            }
        } finally {
            await page.request.delete(`${AUTH_BASE}/api/stories/${id}`);
        }
    });

    test('loads only the font files a page uses', async ({ page }) => {
        const { files } = await watchFonts(page);
        await page.goto('/');
        await expectWebFont(page.getByRole('heading', { name: 'Sign in to LegacyGraph' }), 'Inter');
        await page.waitForLoadState('networkidle');
        // One upright Latin Inter file: no italics, other scripts, Fira Code or Merriweather
        expect(files.map(f => new URL(f.url()).pathname)).toEqual([expect.stringMatching(/\/inter-latin-opsz-normal-[\w-]+\.woff2$/)]);
    });
});
