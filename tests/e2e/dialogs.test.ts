import { test, expect, type Dialog, type Locator, type Page, type Route } from '@playwright/test';

// Dialogs, the asset lightbox, the story editor's footer, the Command Palette and input sizes
// by width (SPECIFICATION.md §6.2.2, §6.4, §6.9.3 and §6.10, docs/responsive-plan.md step 5).
// Every API response these pages need is faked, so nothing is written, and the content (long
// unbroken names, many rows) is the same on every run.

const PHONE = { width: 390, height: 844 };
const PHONE_TURNED = { width: 844, height: 390 };
/** About what is left of a phone's screen above its keyboard. */
const SHORT = { width: 390, height: 480 };
const BELOW_MD = { width: 767, height: 900 };
const MD = { width: 768, height: 900 };
const DESKTOP = { width: 1440, height: 900 };
type Size = { width: number; height: number };

const PNG_BYTES = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

// ── Fake content (invented) ───────────────────────────────────────────────

const UNBROKEN = 'x'.repeat(160);
const LONG_TEXT = Array.from({ length: 60 }, (_, i) => `Line ${i} of the notes about the mill by the river.`).join('\n\n');
const PHOTO = 'mill-photo.png';
const OTHER_PHOTO = `${UNBROKEN.slice(0, 80)}.png`;
const PERSON_ID = 'N_dlg-main';
const RELATIVES = Array.from({ length: 12 }, (_, i) => `N_dlg-rel-${i}`);
const person = (id: string, first: string, last: string, more: object = {}) => ({
    version: '5.1', id, names: [{ first, last, primary: true }], sex: 'F', tags: [], assets: [], events: [],
    relationships: { parents: [] }, scrapbook_md: '', timeline: [], _version: 'v1',
    _computed: { currentSpouse: null, siblings: [], children: [], allSpouses: [] }, ...more,
});
const EVENT = {
    id: 'evt-dlg', type: 'occupation', date: '1901', sort_date: '1901-01-01', title: 'Miller', organization: 'The old mill',
    description: 'Ran the mill', assets: [PHOTO], location: { name: 'Millbrook' },
};
const MAIN = person(PERSON_ID, 'Ottilie', 'Dialogue', {
    assets: [PHOTO, OTHER_PHOTO], events: [EVENT], timeline: [{ type: 'occupation', sort_date: '1901-01-01', data: EVENT }],
    relationships: { parents: [{ id: RELATIVES[0], type: 'biological' }, { id: RELATIVES[1], type: 'biological' }] },
    _computed: { currentSpouse: null, siblings: [], children: RELATIVES.slice(2), allSpouses: [] },
});
const asset = (filename: string, people: string[] = []) => ({
    filename, size: 1234, mimeType: 'image/png', isOrphan: people.length === 0, metadata: { name: filename, description: 'By the river' },
    referencedBy: { people, stories: [], events: [] },
});
const ASSETS = [asset(PHOTO, [PERSON_ID, ...RELATIVES]), asset(OTHER_PHOTO, [PERSON_ID]), ...Array.from({ length: 40 }, (_, i) => asset(`other-${i}.png`))];
const STORY = {
    id: 'dlg-story', content: LONG_TEXT, mentions: [], _version: 'v1',
    metadata: { title: 'The mill story', date: '1901', private: false, people: [], tags: [], assets: [PHOTO, OTHER_PHOTO] },
};
const COMMIT = {
    hash: 'abc1234', fullHash: 'abc1234'.padEnd(40, '0'), message: 'A commit', author: 'Tester', email: 'tester@example.com',
    filesChanged: 1, timestamp: Date.UTC(2020, 0, 1),
};
const USERS = [{ username: 'tester', role: 'admin', email: null }, { username: `u${UNBROKEN.slice(0, 60)}`, role: 'editor', email: null }];
const GEOCODE = Array.from({ length: 40 }, (_, i) => ({
    locationString: i === 0 ? UNBROKEN : `Old Mill Lane ${i}, Millbrook`,
    occurrences: [{ personId: PERSON_ID, personName: 'Ottilie Dialogue', eventId: `e${i}`, eventType: 'birth' }],
    match: { place: { name: 'Millbrook', lat: 1.5, lng: 2.5 }, confidence: 'high', siteName: null },
}));

type Role = 'admin' | 'editor' | 'viewer' | 'guest';

/** Serves the content above. Writes succeed and change nothing, unless a test says otherwise. */
async function fakeApi(page: Page, role: Role = 'admin') {
    const json = (path: string | RegExp, body: unknown) => page.route(
        url => typeof path === 'string' ? url.pathname === path : path.test(url.pathname), route => route.fulfill({ json: body }));
    await json('/api/auth/session', role === 'guest'
        ? { authEnabled: true, username: null, role: null, guestAccess: true, sessionExpired: false }
        : { authEnabled: true, username: 'tester', role, guestAccess: false, sessionExpired: false });
    await json('/api/users', { users: USERS });
    await page.route(url => /^\/api\/people\/N_dlg/.test(url.pathname), (route) => {
        const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]);
        return route.fulfill({ json: id === PERSON_ID ? MAIN : person(id, 'Relative', `Number${id.split('-').at(-1)}`) });
    });
    await json('/api/people', { people: [{ ...MAIN, assetCount: 2 }], totalCount: 1 });
    await json(`/api/people/${PERSON_ID}/history`, { commits: [COMMIT], totalCount: 1, offset: 0, limit: 20 });
    await json('/api/stories', { stories: [], totalCount: 0 });
    await json(`/api/stories/${STORY.id}`, STORY);
    await json('/api/assets', { assets: ASSETS, totalCount: ASSETS.length });
    await json('/api/search', {
        people: Array.from({ length: 8 }, (_, i) => ({ id: `N_dlg-found-${i}`, names: [{ first: 'Found', last: `Person${i} ${'of-the-long-name-'.repeat(4)}` }], sex: 'U', birthDate: '1901' })),
        stories: [], places: [],
    });
    await json('/api/places/search', []);
    await json('/api/system/git-log', { commits: [COMMIT], totalCount: 1, offset: 0, limit: 20 });
    await json(/^\/api\/system\/git-log\/./, { ...COMMIT, fullMessage: 'A commit', parents: [], files: [], truncated: false, totalFiles: 0 });
    await json('/api/system/git-status', { branch: 'main', dirty: false, hasPending: false, pendingFiles: [], lastCommit: COMMIT });
    await json('/api/system/snapshots', { snapshots: [{ name: UNBROKEN, message: null, timestamp: COMMIT.timestamp, taggerName: 'Tester', targetCommit: COMMIT }] });
    await json('/api/geocoding/batch/results', {
        version: 1, completedAt: '2020-01-01T00:00:00Z', results: GEOCODE, stats: { total: 40, high: 40, medium: 0, low: 0, unmatched: 0, alreadyResolved: 3 },
        selections: { checked: [], filter: 'all', searchQuery: '' },
    });
    await json('/api/geocoding/batch/selections', {});
    await page.route(url => url.pathname.startsWith('/assets/'), route => route.fulfill({ contentType: 'image/png', body: PNG_BYTES }));
}

// ── Helpers ───────────────────────────────────────────────────────────────

const topBar = (page: Page) => page.getByRole('banner');
const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: true });
/** The dialog in front. */
const dialog = (page: Page) => page.locator('[role=dialog], [role=alertdialog]').last();

/** Puts the cursor at the end of a paragraph (the End key scrolls the page on a Mac). */
async function cursorAtEnd(paragraph: Locator, how: 'click' | 'tap' = 'click') {
    const { width, height } = (await paragraph.boundingBox())!;
    await paragraph[how]({ position: { x: width - 2, y: height - 6 } });
}

/** Waits until the page's animations (a sheet sliding in) are over. */
async function still(page: Page) {
    await page.evaluate(async () => {
        const frame = () => new Promise(r => requestAnimationFrame(r));
        await frame(); await frame();
        const running = document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity);
        await Promise.allSettled(running.map(a => a.finished));
        await frame();
    });
}

async function resize(page: Page, size: Size) {
    await page.setViewportSize(size);
    await still(page);
}

interface Layout {
    box: { left: number; top: number; right: number; bottom: number };
    /** The footer's buttons that are cut by the screen's edge or covered by something. */
    hidden: string[];
    footerButtons: number;
    /** Text and controls that end outside the dialog, or make a part of it scroll sideways. */
    wide: string[];
    /** Text fields smaller than 16 px. */
    small: string[];
    /** The title is whole: not cut by its header. */
    titleShown: boolean;
}

/** Where the front dialog, its footer and its content are, with the body scrolled to `end`. */
async function layout(page: Page, end: 'top' | 'bottom'): Promise<Layout> {
    return dialog(page).evaluate((root, end) => {
        const name = (e: Element) => (e.getAttribute('aria-label') || e.textContent || e.getAttribute('placeholder') || e.tagName).trim().slice(0, 40);
        const all = [root, ...root.querySelectorAll<HTMLElement>('*')] as HTMLElement[];
        for (const e of all) if (/auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = end === 'top' ? 0 : e.scrollHeight;
        const box = root.getBoundingClientRect();
        const footer = root.querySelector('[data-slot$="dialog-footer"]');
        const buttons = [...(footer?.querySelectorAll('button') ?? [])];
        const shown = (e: Element) => {
            const b = e.getBoundingClientRect();
            if (b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight) return false;
            // A disabled button lets clicks through to what is under it: its footer
            return [[b.left + 2, b.top + b.height / 2], [b.right - 2, b.top + b.height / 2]].every(([x, y]) => footer!.contains(document.elementFromPoint(x, y)));
        };
        const text = (e: Element) => [...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
        // (a clipped separator that bleeds a few px past the edge is fine)
        const wide = all.filter((e) => {
            const s = getComputedStyle(e);
            if (s.display === 'none' || e.closest('.sr-only, .reactEasyCrop_Container')) return false;
            if (/auto|scroll|hidden/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && e.scrollWidth > e.clientWidth + (s.overflowX === 'hidden' ? 8 : 1) && !e.matches('input, textarea')) return true;
            if (!text(e) || s.textOverflow === 'ellipsis') return false;
            const range = document.createRange();
            range.selectNodeContents(e);
            return [...range.getClientRects()].some(r => r.right > box.right + 1 || r.left < box.left - 1);
        });
        const header = root.querySelector('[data-slot$="dialog-header"]')?.getBoundingClientRect();
        const title = root.querySelector('[data-slot$="dialog-title"]')?.getBoundingClientRect();
        const fields = [...root.querySelectorAll<HTMLElement>('input:not([type=checkbox], [type=radio], [type=range], [type=file]), textarea, select, [contenteditable=true]')];
        return {
            box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
            hidden: buttons.filter(b => !shown(b)).map(name),
            footerButtons: buttons.length,
            wide: wide.map(name),
            titleShown: !!header && !!title && title.top >= header.top - 1 && title.bottom <= header.bottom + 1 && title.top >= 0,
            small: fields.filter(f => parseFloat(getComputedStyle(f).fontSize) < 16).map(name),
        };
    }, end);
}

/** Checks the open dialog at one size: its place, its footer and that nothing is cut. */
async function expectLayout(page: Page, size: Size, kind: 'full' | 'fit') {
    await resize(page, size);
    const where = `at ${size.width}×${size.height}`;
    for (const end of ['top', 'bottom'] as const) {
        const l = await layout(page, end);
        expect(l.footerButtons, `buttons in the footer ${where}`).toBeGreaterThan(0);
        expect(l.hidden, `footer buttons not in view ${where}, scrolled to the ${end}`).toEqual([]);
        expect(l.wide, `too wide ${where}`).toEqual([]);
        if (end === 'top') expect(l.titleShown, `title in view ${where}`).toBe(true);
        if (size.width < 768) {
            expect(l.small, `fields under 16 px ${where}`).toEqual([]);
            expect({ left: l.box.left, right: l.box.right, bottom: l.box.bottom }, `a sheet ${where}`)
                .toEqual({ left: 0, right: size.width, bottom: size.height });
            if (kind === 'full') expect(l.box.top, `full height ${where}`).toBe(0);
            else expect(l.box.top, `on screen ${where}`).toBeGreaterThanOrEqual(0);
        } else {
            expect(Math.abs((l.box.left + l.box.right - size.width) / 2), `centered ${where}`).toBeLessThanOrEqual(1);
            expect(l.box.left, `not a sheet ${where}`).toBeGreaterThan(0);
            expect(l.box.top, `top on screen ${where}`).toBeGreaterThan(0);
            expect(l.box.bottom, `bottom on screen ${where}`).toBeLessThan(size.height);
        }
    }
}

async function gotoPerson(page: Page, tab?: string) {
    await page.goto(`/people/${PERSON_ID}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Ottilie Dialogue' })).toBeVisible();
    if (tab) await page.getByRole('tab', { name: tab, exact: true }).click();
}

async function openEvent(page: Page) {
    await gotoPerson(page, 'Timeline');
    await page.getByRole('button', { name: /Occupation/ }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Event' })).toBeVisible();
}

/** Opens a photo from its tile: its buttons show on hover. */
async function openTile(page: Page, filename: string, title: string) {
    const tile = page.locator('.group', { has: page.locator(`img[src="/assets/${filename}"]`) }).filter({ has: page.getByTitle(title) }).first();
    await tile.hover();
    await tile.getByTitle(title).click();
    await expect(page.getByTestId('lightbox-details')).toBeVisible();
}

async function openPersonLightbox(page: Page) {
    await gotoPerson(page, 'Media');
    await openTile(page, PHOTO, 'View full size');
}

async function editStory(page: Page) {
    await page.goto(`/stories/${STORY.id}?mode=edit`);
    await expect(page.locator('[contenteditable="true"]')).toContainText('Line 0');
}

const openSettings = async (page: Page) => {
    await page.goto('/settings');
    await expect(page.getByRole('article')).toBeVisible();
};

/** Every dialog, how to open it, and what it is on phones. */
const DIALOGS: Array<{ name: string; kind: 'full' | 'fit'; open: (page: Page) => Promise<void> }> = [
    { name: 'Create Person', kind: 'full', open: async (page) => { await page.goto('/people'); await button(page, 'New Person').click(); } },
    { name: 'Edit Event', kind: 'full', open: openEvent },
    { name: 'Delete Event?', kind: 'fit', open: async (page) => { await openEvent(page); await button(page, 'Delete Event').click(); } },
    { name: 'Manage Relationships', kind: 'full', open: async (page) => { await gotoPerson(page, 'Profile'); await button(page, 'Manage Relationships').click(); await page.getByRole('tab', { name: /^Children/ }).click(); } },
    { name: 'Link Existing Assets', kind: 'full', open: async (page) => { await gotoPerson(page, 'Media'); await button(page, 'Search existing assets').click(); await expect(dialog(page).locator('img').first()).toBeVisible(); } },
    {
        name: 'Upload Files', kind: 'full', open: async (page) => {
            await page.goto('/assets');
            await button(page, 'Upload').click();
            await dialog(page).locator('input[type=file]').setInputFiles(Array.from({ length: 12 }, (_, i) => ({ name: i ? `file-${i}.png` : `${UNBROKEN}.png`, mimeType: 'image/png', buffer: PNG_BYTES })));
            await expect(dialog(page).getByText('file-11.png')).toBeAttached();
        },
    },
    {
        name: 'Someone else changed this story', kind: 'full', open: async (page) => {
            await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.request().method() === 'PUT'
                ? route.fulfill({ status: 409, json: { error: 'changed', code: 'CONFLICT', current: { ...STORY, _version: 'v2' }, currentVersion: 'v2' } })
                : route.fulfill({ json: STORY }));
            await editStory(page);
            await page.getByPlaceholder('Story title…').fill('Changed here');
            await button(page, 'Save').click();
        },
    },
    { name: 'Discard changes?', kind: 'fit', open: async (page) => { await editStory(page); await openDiscard(page); } },
    { name: 'Restore everything?', kind: 'fit', open: async (page) => { await openSettings(page); await button(page, `Restore snapshot ${UNBROKEN}`).click(); } },
    {
        name: 'Restore a person', kind: 'fit', open: async (page) => {
            const after = `version: "5.1"\nid: ${PERSON_ID}\nnames:\n  - first: Ottilie\n    last: ${UNBROKEN}\n    primary: true\nsex: F\n`;
            await page.route(url => /^\/api\/system\/git-log\/./.test(url.pathname), route => route.fulfill({ json: {
                ...COMMIT, fullMessage: 'A commit', parents: [], truncated: false, totalFiles: 1,
                files: [{ path: `people/${PERSON_ID}.yaml`, status: 'modified', isBinary: false, before: '', after }],
            } }));
            await gotoPerson(page, 'More');
            await page.getByRole('tab', { name: 'History' }).click();
            await button(page, `Restore this version (${COMMIT.hash})`).click();
            await expect(dialog(page).getByRole('table', { name: 'What changes' })).toContainText(UNBROKEN);
        },
    },
    { name: 'Force Rebuild', kind: 'fit', open: async (page) => { await openSettings(page); await page.getByRole('button', { name: /Force Rebuild/ }).click(); } },
    { name: 'New Snapshot', kind: 'full', open: async (page) => { await openSettings(page); await page.getByRole('button', { name: /New Snapshot/i }).click(); } },
    { name: 'Add user', kind: 'full', open: async (page) => { await openSettings(page); await button(page, 'Add user').click(); } },
    { name: 'Reset password', kind: 'full', open: async (page) => { await openSettings(page); await button(page, `Reset password for ${USERS[1].username}`).click(); } },
    { name: 'Remove user', kind: 'fit', open: async (page) => { await openSettings(page); await button(page, `Remove ${USERS[1].username}`).click(); } },
    { name: 'Batch Geocoding Results', kind: 'full', open: async (page) => { await openSettings(page); await page.getByRole('button', { name: /Review Results/ }).click(); await expect(dialog(page).getByText('Old Mill Lane 1,', { exact: false }).first()).toBeVisible(); } },
    {
        name: 'Import confirmation', kind: 'fit', open: async (page) => {
            await openSettings(page);
            await page.locator('#gedcom-upload').setInputFiles({ name: 'tree.ged', mimeType: 'text/plain', buffer: Buffer.from('0 HEAD') });
            await page.getByRole('button', { name: /^(Start )?Import/ }).last().click();
        },
    },
    {
        name: 'Delete asset?', kind: 'fit', open: async (page) => {
            await page.goto('/assets');
            await openTile(page, OTHER_PHOTO, 'View details');
            await page.getByTestId('lightbox-details').getByRole('button', { name: /^Delete asset/ }).click();
        },
    },
    { name: 'Remove Asset', kind: 'fit', open: async (page) => { await openPersonLightbox(page); await page.getByTestId('lightbox-details').getByRole('button', { name: /^Delete asset/ }).click(); } },
    { name: 'Crop avatar', kind: 'full', open: async (page) => { await openPersonLightbox(page); await button(page, 'Crop avatar').click(); await expect(dialog(page).locator('.reactEasyCrop_CropArea')).toBeVisible(); } },
];

/** Discard, wherever it is at this width. */
async function openDiscard(page: Page) {
    await button(page, 'Discard').click();
    await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible();
}

test.describe('every dialog', () => {
    for (const { name, kind, open } of DIALOGS) {
        test(`${name}: a sheet on phones, centered from 768, its footer always in view`, async ({ page }) => {
            const errors: string[] = [];
            await fakeApi(page);
            await page.setViewportSize(PHONE);
            await open(page);
            await expect(dialog(page)).toBeVisible();
            page.on('pageerror', e => errors.push(e.message));
            await dialog(page).evaluate(e => e.setAttribute('data-same', 'yes'));
            for (const size of [PHONE, SHORT, BELOW_MD, MD, PHONE_TURNED, DESKTOP, PHONE]) await expectLayout(page, size, kind);
            // The same element all along: nothing in it was mounted again
            await expect(dialog(page)).toHaveAttribute('data-same', 'yes');
            expect(errors).toEqual([]);
        });
    }

    test('a short confirmation is only as tall as its text', async ({ page }) => {
        await fakeApi(page);
        await page.setViewportSize(PHONE);
        await editStory(page);
        await openDiscard(page);
        await still(page);
        const { box } = await layout(page, 'top');
        expect(box.bottom - box.top).toBeLessThan(PHONE.height / 2);
    });
});

test('after a bulk upload, the refused files are named and no file is left to be sent twice', async ({ page }) => {
    await fakeApi(page);
    await page.route(url => url.pathname === '/api/assets/upload', route => route.fulfill({ json: {
        uploaded: [{ filename: 'one.txt', originalName: 'one.txt' }],
        rejected: [{ originalName: 'big.png', reason: 'Larger than 50 MB' }],
    } }));
    await page.goto('/assets');
    await button(page, 'Upload').click();
    const upload = page.getByRole('dialog', { name: 'Upload Files' });
    await upload.locator('input[type=file]').setInputFiles([
        { name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('one') }, { name: 'big.png', mimeType: 'image/png', buffer: PNG_BYTES },
    ]);
    await upload.getByRole('button', { name: 'Upload (2 files)' }).click();
    await expect(upload.getByText('big.png — Larger than 50 MB')).toBeVisible();
    await expect(upload.getByText('one.txt')).toHaveCount(0);
    await expect(upload.getByRole('button', { name: /^Upload \(/ })).toBeDisabled();
});

// ── Forms kept, focus, closing ────────────────────────────────────────────

test('turning the phone keeps what was typed in the event editor, and its scroll position', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    const editor = page.getByRole('dialog', { name: 'Edit Event' });
    await editor.getByPlaceholder('Optional notes...').fill('Typed on the phone');
    await editor.getByPlaceholder('Job title').fill('Head miller');
    await resize(page, SHORT);
    const scrollTop = () => editor.locator('[data-slot=dialog-body]').evaluate(e => Math.round(e.scrollTop));
    await editor.locator('[data-slot=dialog-body]').evaluate((e) => { e.scrollTop = 90; });
    for (const size of [PHONE_TURNED, SHORT]) {
        await resize(page, size);
        expect(await scrollTop()).toBe(90);
        await expect(editor.getByPlaceholder('Optional notes...')).toHaveValue('Typed on the phone');
        await expect(editor.getByPlaceholder('Job title')).toHaveValue('Head miller');
    }
});

test('a validation error leaves the footer in view, and no toast covers it', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    await dialog(page).getByPlaceholder('Job title').fill('');
    await button(dialog(page), 'Update').click();
    await expect(page.locator('[data-sonner-toast]')).toContainText('is required');
    await still(page);
    expect((await layout(page, 'bottom')).hidden).toEqual([]);
    // And one inside the dialog
    await page.goto('/settings');
    await button(page, 'Add user').click();
    await page.getByLabel('Username').fill('someone');
    await page.getByLabel('Password', { exact: true }).fill('short');
    await resize(page, SHORT);
    await button(dialog(page), 'Add user').click();
    await expect(dialog(page).getByRole('alert')).toBeVisible();
    expect((await layout(page, 'bottom')).hidden).toEqual([]);
});

test('a confirmation over a sheet closes alone, by Escape or a tap outside, and gives focus back', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    const editor = page.getByRole('dialog', { name: 'Edit Event' });
    const confirm = page.getByRole('dialog', { name: 'Delete Event?' });
    await editor.getByPlaceholder('Optional notes...').fill('Not lost');
    for (const close of [() => page.keyboard.press('Escape'), () => page.mouse.click(195, 60)]) {
        await button(editor, 'Delete Event').click();
        await expect(confirm).toBeVisible();
        await still(page);
        await close();
        await expect(confirm).toHaveCount(0);
        await expect(button(editor, 'Delete Event')).toBeFocused();
        await expect(editor.getByPlaceholder('Optional notes...')).toHaveValue('Not lost');
    }
});

test('a dialog the palette opens is a sheet too, and returns focus to the search button', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await page.goto('/people');
    const search = topBar(page).getByRole('button', { name: /Search/ });
    await search.click();
    await page.getByRole('option', { name: 'Create Person' }).click();
    await expect(page.getByRole('dialog', { name: 'Create Person' })).toBeVisible();
    await expectLayout(page, PHONE, 'full');
    await button(dialog(page), 'Cancel').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(search).toBeFocused();
});

// ── The on-screen keyboard ────────────────────────────────────────────────

/** Makes the browser report a keyboard: the visual viewport ends `height` px above the page's end. */
async function showKeyboard(page: Page, height: number, scale = 1, panned = 0) {
    await page.evaluate(({ height, scale, panned }) => {
        const vv = window.visualViewport!;
        Object.defineProperty(vv, 'height', { configurable: true, get: () => (window.innerHeight - height) / scale });
        Object.defineProperty(vv, 'offsetTop', { configurable: true, get: () => panned });
        Object.defineProperty(vv, 'scale', { configurable: true, get: () => scale });
        vv.dispatchEvent(new Event('resize'));
    }, { height, scale, panned });
    await still(page);
}
const bottomOf = (l: Locator) => l.evaluate(e => Math.round(e.getBoundingClientRect().bottom));

test('sheets, the palette and the story footer stay above the keyboard; pinch zoom moves nothing', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    await showKeyboard(page, 340);
    expect(await bottomOf(dialog(page))).toBe(PHONE.height - 340);
    expect((await layout(page, 'bottom')).hidden).toEqual([]);
    await showKeyboard(page, 0);
    expect(await bottomOf(dialog(page))).toBe(PHONE.height);
    await showKeyboard(page, 0, 2);
    expect(await bottomOf(dialog(page))).toBe(PHONE.height);
    await showKeyboard(page, 0);

    // Turned sideways: centered in what is left
    await resize(page, PHONE_TURNED);
    await showKeyboard(page, 160);
    expect(await bottomOf(dialog(page))).toBeLessThanOrEqual(PHONE_TURNED.height - 160);
    expect((await layout(page, 'bottom')).hidden).toEqual([]);

    await page.setViewportSize(PHONE);
    await editStory(page);
    await showKeyboard(page, 340);
    expect(await bottomOf(button(page, 'Save'))).toBeLessThanOrEqual(PHONE.height - 340);

    await topBar(page).getByRole('button', { name: /Search/ }).click();
    await dialog(page).getByRole('combobox').fill('Found');
    await expect(page.getByRole('option', { name: /Person7/ })).toBeAttached();
    await still(page);
    expect(await bottomOf(dialog(page))).toBeLessThanOrEqual(PHONE.height - 340);
});

test('sheets stay above the keyboard when the browser has moved the page up', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    for (const panned of [270, 300, 336]) {
        await showKeyboard(page, 336, 1, panned);
        expect(await bottomOf(dialog(page)), `moved up ${panned} px`).toBe(PHONE.height - 336 + panned);
    }
});

test('the field being typed in stays in view when the keyboard opens', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    const field = dialog(page).getByPlaceholder('Optional notes...');
    const organization = dialog(page).locator('input:visible').last();
    for (const f of [organization, field]) {
        await showKeyboard(page, 0);
        await f.focus();
        await showKeyboard(page, 400);
        const body = (await dialog(page).locator('[data-slot=dialog-body]').boundingBox())!;
        const box = (await f.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(body.y);
        expect(box.y + box.height).toBeLessThanOrEqual(body.y + body.height);
    }

    // The story's cursor, in one long editable area
    await editStory(page);
    await cursorAtEnd(page.locator('[contenteditable="true"]').getByText('Line 7 of'));
    await showKeyboard(page, 400);
    const caret = await page.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().bottom);
    expect(caret).toBeGreaterThan(0);
    expect(caret).toBeLessThanOrEqual((await footer(page).boundingBox())!.y);
});

test('a dialog opened on a phone that is turned there and back returns focus to its button', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    for (const [tab, name] of [['Profile', 'Manage Relationships'], ['Media', 'Search existing assets']]) {
        await gotoPerson(page, tab);
        await button(page, name).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await resize(page, PHONE_TURNED);
        await resize(page, PHONE);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(button(page, name)).toBeFocused();
    }
});

test('on a phone turned sideways the line being typed is shown above the keyboard', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE_TURNED);
    await editStory(page);
    const line = page.locator('[contenteditable="true"]').getByText('Line 3 of');
    await line.scrollIntoViewIfNeeded();
    await cursorAtEnd(line);
    await showKeyboard(page, 200);
    const caret = await page.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().bottom);
    expect(caret).toBeGreaterThan(48);
    expect(caret).toBeLessThanOrEqual(PHONE_TURNED.height - 200);
});

test('moving the page with the keyboard open does not scroll back to the field', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await editStory(page);
    await cursorAtEnd(page.locator('[contenteditable="true"]').getByText('Line 3 of'));
    await showKeyboard(page, 400, 1, 100);
    const body = page.getByTestId('page-body');
    await body.evaluate((e) => { e.scrollTop = 1500; });
    await showKeyboard(page, 400, 1, 40);
    expect(await body.evaluate(e => e.scrollTop)).toBe(1500);
});

test('the relationship editor drops the picked person once the search text is changed', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(DESKTOP);
    await gotoPerson(page);
    await button(page, 'Manage Relationships').click();
    const editor = page.getByRole('dialog');
    for (const kind of ['Parent', 'Child', 'Spouse', 'Sibling']) {
        await editor.getByRole('tab', { name: new RegExp(`^${kind.slice(0, 5)}`) }).click();
        const search = editor.getByPlaceholder(/^Search/);
        const add = button(editor, new RegExp(`^(Add|Link) ${kind}$`, 'i'));
        await search.fill('Found');
        await editor.getByRole('button', { name: /Found Person0/ }).click();
        await expect(search).toHaveValue(/^Found Person0/);
        if (kind === 'Sibling') await editor.getByRole('checkbox').first().check();
        await expect(add, kind).toBeEnabled();
        await search.fill('Someone else');
        await expect(add, kind).toBeDisabled();
    }
});

test('Escape in an open list closes the list, not the dialog', async ({ page }) => {
    await fakeApi(page);
    await page.route(url => url.pathname === '/api/places/search', route => route.fulfill({ json: [{ name: 'Millbrook', lat: 1.5, lng: 2.5 }] }));
    await page.setViewportSize(PHONE);
    await openEvent(page);
    const list = dialog(page).locator('[data-dropdown]');
    await dialog(page).getByPlaceholder('Job title').fill('Typed');
    await button(dialog(page), 'Occupation').click();
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(dialog(page).getByPlaceholder('Job title')).toHaveValue('Typed');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await gotoPerson(page, 'Profile');
    await button(page, 'Manage Relationships').click();
    await dialog(page).getByPlaceholder(/Search/).fill('Found');
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(dialog(page).getByPlaceholder(/Search/)).toHaveValue('Found');
    // The asset picker's people list
    await gotoPerson(page, 'Media');
    await button(page, 'Search existing assets').click();
    await dialog(page).getByPlaceholder('Search or @mention…').fill('@Fou');
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Link Existing Assets' })).toBeVisible();

    await gotoPerson(page, 'Profile');
    await button(page, 'Manage Relationships').click();
    await dialog(page).getByPlaceholder(/Search/).fill('Found');
    await expect(list).toBeVisible();
    await page.keyboard.press('Escape');
    // Typing opens it again
    await dialog(page).getByPlaceholder(/Search/).press('x');
    await expect(list).toBeVisible();
});

test('lists that open in a dialog can be seen: people to relate, and places', async ({ page }) => {
    await fakeApi(page);
    await page.route(url => url.pathname === `/api/people/${PERSON_ID}`, route => route.fulfill({ json: person(PERSON_ID, 'Ottilie', 'Dialogue') }));
    for (const size of [DESKTOP, PHONE, PHONE_TURNED]) {
        await page.setViewportSize(DESKTOP);
        await gotoPerson(page);
        await button(page, 'Manage Relationships').click();
        await resize(page, size);
        for (const tab of ['Parents', 'Children', 'Spouses']) {
            await page.getByRole('tab', { name: tab }).click();
            await dialog(page).getByPlaceholder(/Search/).fill('Found');
            const list = dialog(page).locator('[data-dropdown]');
            await expect(list).toContainText('Person7');
            await still(page);
            const shown = await list.evaluate((e) => {
                const [l, b] = [e.getBoundingClientRect(), e.closest('[data-slot=dialog-body]')!.getBoundingClientRect()];
                return Math.min(l.bottom, b.bottom) - Math.max(l.top, b.top);
            });
            const where = `${tab} at ${size.width}×${size.height}`;
            expect(shown, where).toBeGreaterThanOrEqual(size.height < 500 ? 85 : 190);
            await expect(dialog(page).getByPlaceholder(/Search/), where).toBeInViewport({ ratio: 1 });
        }
    }
});

test('Escape in a confirmation over the lightbox closes only the confirmation', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    await resize(page, DESKTOP);
    const editor = page.getByRole('dialog', { name: 'Edit Event' });
    await editor.locator(`img[src="/assets/${PHOTO}"]`).hover();
    await editor.locator('.group', { has: page.locator(`img[src="/assets/${PHOTO}"]`) }).last().locator('button').first().click();
    const details = page.getByTestId('lightbox-details');
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: /^Delete asset/ }).click();
    const confirm = page.getByRole('dialog', { name: /Remove asset/i });
    await expect(confirm).toBeVisible();
    await still(page);
    await page.keyboard.press('Escape');
    await expect(confirm).toHaveCount(0);
    await expect(details).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(editor).toBeVisible();
});

test('long text without a break stays inside the lightbox\'s parts', async ({ page }) => {
    await fakeApi(page);
    const odd = `${UNBROKEN.slice(0, 90)}.zip`;
    await page.route(url => url.pathname === '/api/assets', route => route.fulfill({ json: { assets: [{ ...asset(odd), mimeType: 'application/zip', metadata: { description: UNBROKEN } }], totalCount: 1 } }));
    await page.setViewportSize(DESKTOP);
    await page.goto('/assets');
    const open = page.getByTitle('View details');
    await open.hover();
    await open.click();
    for (const size of [DESKTOP, PHONE]) {
        await resize(page, size);
        for (const part of ['lightbox-asset', 'lightbox-details']) {
            expect(await page.getByTestId(part).evaluate(root => [root, ...root.querySelectorAll('*')]
                .filter(e => e.scrollWidth > e.clientWidth + 1 && e.clientWidth && getComputedStyle(e).textOverflow !== 'ellipsis' && getComputedStyle(e).display !== 'inline')
                .map(e => e.className.toString().slice(0, 60))), `${part} at ${size.width}`).toEqual([]);
        }
    }
});

// ── Command Palette ───────────────────────────────────────────────────────

test('the palette is anchored to the top on phones and centered from 768', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await page.goto('/people');
    await topBar(page).getByRole('button', { name: /Search/ }).click();
    const input = dialog(page).getByRole('combobox');
    await expect(input).toBeFocused();
    for (const size of [PHONE, BELOW_MD, SHORT]) {
        await resize(page, size);
        for (const query of ['', 'Found']) {
            await input.fill(query);
            if (query) await expect(page.getByRole('option', { name: /Person0/ })).toBeVisible();
            const l = await layout(page, 'top');
            expect({ left: l.box.left, top: l.box.top, right: l.box.right }).toEqual({ left: 0, top: 0, right: size.width });
            expect(l.box.bottom).toBeLessThan(size.height);
            expect(l.small).toEqual([]);
            expect(l.wide, `too wide at ${size.width}×${size.height} for "${query}"`).toEqual([]);
        }
    }
    await resize(page, MD);
    const { box } = await layout(page, 'top');
    expect(box.top).toBeGreaterThan(100);
    expect(Math.abs((box.left + box.right - MD.width) / 2)).toBeLessThanOrEqual(1);
    await expect(input).toHaveValue('Found');
    await resize(page, PHONE);
    await page.keyboard.press('Escape');
    await expect(topBar(page).getByRole('button', { name: /Search/ })).toBeFocused();
});

// ── Asset lightbox ────────────────────────────────────────────────────────

test('the lightbox stacks on phones and is side by side from 768, keeping what is typed', async ({ page }) => {
    await fakeApi(page);
    // A tall photo, larger than any screen here
    await page.route(url => url.pathname === `/assets/${PHOTO}`, route => route.fulfill({
        contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="4000"><rect width="3000" height="4000" fill="teal"/></svg>',
    }));
    await page.setViewportSize(PHONE);
    await page.goto('/assets');
    await openTile(page, PHOTO, 'View details');
    const photoInside = async () => {
        const [photo, pane] = [(await image.locator('img').boundingBox())!, (await image.boundingBox())!];
        expect(Math.max(photo.height / pane.height, photo.width / pane.width), 'fills its pane').toBeGreaterThan(0.9);
        expect(photo.y).toBeGreaterThanOrEqual(pane.y - 1);
        expect(photo.y + photo.height).toBeLessThanOrEqual(pane.y + pane.height + 1);
    };
    const image = page.getByTestId('lightbox-asset');
    const details = page.getByTestId('lightbox-details');
    const close = button(page, 'Close');
    const remove = details.getByRole('button', { name: /^Delete asset/ });
    await page.getByRole('button', { name: 'By the river' }).click();
    const description = details.locator('textarea');
    await description.fill('Typed about the photo');
    const rects = async () => {
        await still(page);
        const [i, d] = [(await image.boundingBox())!, (await details.boundingBox())!];
        return { i, d };
    };
    for (const size of [PHONE, SHORT, BELOW_MD, PHONE]) {
        await page.setViewportSize(size);
        const { i, d } = await rects();
        expect(i.width).toBe(size.width);
        expect(d.width).toBe(size.width);
        expect(d.y).toBeGreaterThanOrEqual(i.y + i.height - 1);
        expect(i.height).toBeGreaterThan(size.height * 0.25);
        await photoInside();
        expect(Math.round(d.y + d.height)).toBe(size.height);
        await expect(close).toBeInViewport({ ratio: 1 });
        await expect(remove).toBeInViewport({ ratio: 1 });
        expect(await description.evaluate(e => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);
        // The metadata scrolls to its end: the field that links people
        const link = page.getByPlaceholder('Link a person…');
        await link.scrollIntoViewIfNeeded();
        await expect(link).toBeInViewport({ ratio: 1 });
        await expect(description).toHaveValue('Typed about the photo');
    }
    for (const size of [MD, PHONE_TURNED, DESKTOP]) {
        await page.setViewportSize(size);
        const { i, d } = await rects();
        expect(d.x).toBeGreaterThanOrEqual(i.x + i.width - 1);
        expect(d.width).toBe(288);
        expect(Math.round(i.height)).toBe(Math.round(size.height * 0.9));
        await photoInside();
        await expect(close).toBeInViewport({ ratio: 1 });
        await expect(description).toHaveValue('Typed about the photo');
    }
    await close.click();
    await expect(image).toHaveCount(0);
});

test('a viewer sees the stacked lightbox without anything to edit', async ({ page }) => {
    await fakeApi(page, 'viewer');
    await page.setViewportSize(PHONE);
    await page.goto('/assets');
    await openTile(page, PHOTO, 'View details');
    await expect(page.getByTestId('lightbox-details')).toBeVisible();
    await expect(page.getByPlaceholder('Link a person…')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Delete asset/ })).toHaveCount(0);
    await expect(button(page, 'Close')).toBeInViewport({ ratio: 1 });
});

// ── Story editor ──────────────────────────────────────────────────────────

const footer = (page: Page) => page.getByTestId('page-footer');

test.describe('story editor', () => {
    test('on phones Save and Discard are in a footer that stays, and Delete is in the menu', async ({ page }) => {
        await fakeApi(page);
        await page.setViewportSize(PHONE);
        await editStory(page);
        for (const size of [PHONE, SHORT, BELOW_MD]) {
            await resize(page, size);
            for (const top of [0, 1e6]) {
                await page.getByTestId('page-body').evaluate((e, y) => { e.scrollTop = y; }, top);
                for (const name of ['Discard', 'Save']) await expect(button(footer(page), name)).toBeInViewport({ ratio: 1 });
            }
        }
        await expect(button(topBar(page), 'Save')).toHaveCount(0);
        await button(topBar(page), 'More actions').click();
        await expect(page.getByRole('menuitem')).toHaveText(['Delete']);
        await page.keyboard.press('Escape');

        await button(footer(page), 'Discard').click();
        await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Keep editing').click();
        await expect(button(footer(page), 'Discard')).toBeFocused();

        // Turned while the question is open: focus goes to the same action, now in the top bar
        await button(footer(page), 'Discard').click();
        await resize(page, PHONE_TURNED);
        await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Keep editing').click();
        await expect(button(topBar(page), 'Discard')).toBeFocused();

        await resize(page, MD);
        await expect(footer(page)).toHaveCount(0);
        for (const name of ['Save', 'Discard', 'Delete']) await expect(button(topBar(page), name)).toBeVisible();
    });

    test('a story opened or reloaded in edit mode has its text, so saving cannot empty it', async ({ page }) => {
        await fakeApi(page);
        const saved: string[] = [];
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, (route) => {
            if (route.request().method() !== 'PUT') return route.fulfill({ json: STORY });
            saved.push(route.request().postDataJSON().content);
            return route.fulfill({ json: { ...STORY, _version: 'v2' } });
        });
        await editStory(page);
        await page.reload();
        await expect(page.locator('[contenteditable="true"]')).toContainText('Line 59 of');
        await expect(page.getByText('Saved', { exact: true })).toBeVisible();
        await page.getByPlaceholder('Story title…').fill('Another title');
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect.poll(() => saved.length).toBeGreaterThan(0);
        expect(saved[0]).toContain('Line 0 of');
        expect(saved[0]).toContain('Line 59 of');
    });

    test('undo stops at the text the story was loaded with, or a new one started from', async ({ page }) => {
        await fakeApi(page);
        const editor = page.locator('[contenteditable="true"]');
        const undo = async () => { for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z'); };
        for (const pause of [0, 700]) {
            await editStory(page);
            await editor.getByText('Line 0 of').click();
            await undo();
            await expect(editor).toContainText('Line 59 of');
            await page.waitForTimeout(pause);
            await page.keyboard.type('Typed');
            await expect(editor).toContainText('Typed');
            await undo();
            await expect(editor).not.toContainText('Typed');
            await expect(editor).toContainText('Line 59 of');
        }
        // What is typed in an empty story isn't put in again as if it had just been loaded
        await page.goto('/stories/new');
        await editor.click();
        await page.keyboard.type('First words');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        await page.keyboard.type(' and more');
        await expect(editor).toHaveText('First words and more');
        await undo();
        await expect(editor).toHaveText('');
    });

    test('going from one story to another shows and saves the right text', async ({ page }) => {
        await fakeApi(page);
        const stories = ['a', 'b'].map(n => ({ ...STORY, id: `dlg-${n}`, content: `Text of story ${n}`, metadata: { ...STORY.metadata, title: `Story ${n}`, assets: [] } }));
        const saved: Array<{ id: string; content: string }> = [];
        for (const story of stories) {
            await page.route(url => url.pathname === `/api/stories/${story.id}`, (route) => {
                if (route.request().method() === 'PUT') saved.push({ id: story.id, content: route.request().postDataJSON().content });
                return route.fulfill({ json: story });
            });
        }
        await page.route(url => url.pathname === '/api/stories', route => route.fulfill({ json: {
            stories: stories.map(s => ({ id: s.id, title: s.metadata.title, date: '1901', people: [], excerpt: s.content, private: false })), totalCount: 2,
        } }));
        await page.setViewportSize(DESKTOP);
        await page.goto('/stories/dlg-a');
        await expect(page.getByText('Text of story a')).toBeVisible();
        await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
        await page.getByText('Story b', { exact: true }).click();
        await expect(page.getByText('Text of story b')).toBeVisible();
        await page.evaluate(() => window.history.go(-2));
        await expect(page).toHaveURL(/dlg-a$/);
        await expect(page.getByText('Text of story a')).toBeVisible();
        await expect(page.getByText('Text of story b')).toHaveCount(0);
        await button(page, 'Edit Story').click();
        await page.locator('[contenteditable="true"]').getByText('Text of story a').click();
        await page.keyboard.type('X');
        await button(page, 'Save').click();
        await expect.poll(() => saved.length).toBeGreaterThan(0);
        for (const s of saved) {
            expect(s.id).toBe('dlg-a');
            expect(s.content).not.toContain('story b');
        }
    });

    test('a story changed elsewhere shows its new text when opened again, and edits start from it', async ({ page }) => {
        await fakeApi(page);
        let content = 'Old text';
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.fulfill({ json: { ...STORY, content, _version: content } }));
        await page.route(url => url.pathname === '/api/stories', route => route.fulfill({ json: {
            stories: [{ id: STORY.id, title: 'The mill story', date: '1901', people: [], excerpt: 'An excerpt', private: false }], totalCount: 1,
        } }));
        await page.clock.install();
        await page.setViewportSize(DESKTOP);
        await page.goto(`/stories/${STORY.id}`);
        await expect(page.getByText('Old text')).toBeVisible();
        await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
        await expect(page.getByText('An excerpt')).toBeVisible();
        content = 'New text';
        // Long enough for the copy kept in the page to be asked for again
        await page.clock.fastForward('02:00');
        await page.getByText('The mill story', { exact: true }).click();
        await expect(page.getByText('New text')).toBeVisible();
        await expect(page.getByText('Old text')).toHaveCount(0);
        await button(page, 'Edit Story').click();
        await expect(page.locator('[contenteditable="true"]')).toHaveText('New text');
    });

    /** A story kept as the server keeps it: a version per write, and a conflict for an old one. */
    async function storyServer(page: Page, content: string) {
        const server = { content, title: 'The mill story', date: '1901' as string | null, version: 1, fail: false, offline: false, loseAnswer: false, puts: [] as string[], hold: null as Promise<void> | null, holdPut: null as Promise<void> | null, deleted: false, assets: [] as string[] };
        const story = () => ({ ...STORY, content: server.content, _version: `v${server.version}`, metadata: { ...STORY.metadata, title: server.title, date: server.date ?? undefined, assets: server.assets } });
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, async (route) => {
            const request = route.request();
            if (server.deleted) return route.fulfill({ status: 404, json: { error: 'Story not found' } });
            if (request.method() !== 'PUT') {
                const json = story();
                await server.hold;
                return route.fulfill({ json }).catch(() => {});
            }
            if (server.fail) return route.fulfill({ status: 500, json: { error: 'disk full' } });
            if (server.offline) return route.abort('internetdisconnected');
            await server.holdPut;
            const previous = `v${server.version}`;
            if (request.headers()['if-match'] !== `"${previous}"`) {
                return route.fulfill({ status: 409, json: { error: 'Conflict', code: 'CONFLICT', current: story(), current_version: previous, modified_by: 'other', modified_at: new Date().toISOString() } });
            }
            const data = request.postDataJSON();
            server.puts.push(data.content);
            server.content = data.content;
            if (data.title !== undefined) server.title = data.title;
            // As the real server: null removes it, left out keeps it
            if (data.date !== undefined) server.date = data.date;
            server.version++;
            // Written, but the connection breaks before the answer
            if (server.loseAnswer) return route.abort('connectionreset');
            return route.fulfill({ json: story(), headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` } });
        });
        await page.route(url => url.pathname === '/api/stories', route => route.fulfill({ json: {
            stories: [{ id: STORY.id, title: 'In the list', date: '1901', people: [], excerpt: 'An excerpt', private: false }], totalCount: 1,
        } }));
        await page.setViewportSize(DESKTOP);
        return server;
    }
    const byOther = (server: { content: string; title: string; version: number }, content: string) => { Object.assign(server, { content, title: 'Their title' }); server.version++; };
    const discard = async (page: Page) => {
        await openDiscard(page);
        await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
    };

    test('a story changed elsewhere is edited from its new copy, unless something is unsaved', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        await page.clock.install();
        const editor = page.locator('[contenteditable="true"]');
        const title = page.getByPlaceholder('Story title…');
        const leaveAndReturn = async (typed?: string) => {
            await page.goto(`/stories/${STORY.id}`);
            await expect(page.getByText(server.content)).toBeVisible();
            await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
            await expect(page.getByText('An excerpt')).toBeVisible();
            byOther(server, 'Their text');
            let release = () => {};
            server.hold = new Promise<void>((r) => { release = r; });
            await page.clock.fastForward('02:00');
            await page.getByText('In the list', { exact: true }).click();
            await button(page, 'Edit Story').click();
            await expect(editor).toHaveText('Old text');
            if (typed) {
                await editor.click();
                await page.keyboard.type(typed);
            }
            release();
            server.hold = null;
        };
        await leaveAndReturn();
        await expect(title).toHaveValue('Their title');
        await expect(editor).toHaveText('Their text');
        // No false conflict, and Discard goes back to their text
        await editor.click();
        await page.keyboard.type('X');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        await page.clock.fastForward('00:04');
        await expect.poll(() => server.puts.length).toBe(1);
        await expect(page.getByText('Saved', { exact: true })).toBeVisible();
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Their text');
        expect(server.title).toBe('Their title');

        // Typed before the new copy came: all of it stays, and saving asks
        Object.assign(server, { content: 'Old text', title: 'The mill story' });
        await leaveAndReturn('Mine ');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        await page.clock.runFor(500);
        await expect(editor).toContainText('Mine');
        await expect(title).toHaveValue('The mill story');
        await page.clock.fastForward('00:04');
        await expect(page.getByRole('dialog', { name: /conflict|changed/i })).toBeVisible();
        expect(server.content).toBe('Their text');
    });

    test('a copy asked for before a save does not put the old text back after it', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        await page.clock.install();
        await page.goto(`/stories/${STORY.id}`);
        await expect(page.getByText('Old text')).toBeVisible();
        await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
        await expect(page.getByText('An excerpt')).toBeVisible();
        let release = () => {};
        server.hold = new Promise<void>((r) => { release = r; });
        await page.clock.fastForward('02:00');
        await page.getByText('In the list', { exact: true }).click();
        await button(page, 'Edit Story').click();
        const editor = page.locator('[contenteditable="true"]');
        await editor.click();
        await page.keyboard.type('Mine ');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        await page.clock.fastForward('00:04');
        await expect.poll(() => server.puts.length).toBe(1);
        await expect(page.getByText('Saved', { exact: true })).toBeVisible();
        release();
        await page.clock.runFor(500);
        await expect(editor).toContainText('Mine');
        await page.waitForTimeout(300);
        await expect(editor).toContainText('Mine');
    });

    test('leaving with something unsaved asks, after an earlier save too, and again after Escape', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        for (const word of ['One ', 'Two ']) {
            await editor.click();
            await page.keyboard.type(word);
            await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
            if (word === 'One ') {
                await button(page, 'Save').click();
                await button(page, 'Edit Story').click();
            }
        }
        for (let i = 0; i < 2; i++) {
            await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
            await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
        }
        await expect(editor).toContainText('Two');
        expect(server.puts[0]).toContain('One');
    });

    test('a Discard that fails says so and keeps what is shown; with nothing saved yet it needs no server', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.type('Mine ');
        await expect.poll(() => server.puts.length, { timeout: 8000 }).toBe(1);
        await expect(page.getByText('Saved', { exact: true })).toBeVisible();
        server.fail = true;
        await discard(page);
        await expect(page.locator('[data-sonner-toast]').first()).toContainText('Failed to discard');
        await expect(editor).toContainText('Mine');
        // Auto-save goes on for what wasn't saved yet
        await editor.click();
        await page.keyboard.type('More ');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        await discard(page);
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Failed to discard' }).first()).toBeVisible();
        server.fail = false;
        await expect.poll(() => server.content, { timeout: 8000 }).toContain('More');
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Old text');

        await button(page, 'Edit Story').click();
        await editor.click();
        await page.keyboard.type('Never saved ');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        server.fail = true;
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect(page.getByText('Never saved')).toHaveCount(0);
    });

    test('what is typed during a slow Discard is discarded too', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.type('Mine ');
        await expect.poll(() => server.puts.length, { timeout: 8000 }).toBe(1);
        await expect(page.getByText('Saved', { exact: true })).toBeVisible();
        let answer = () => {};
        server.holdPut = new Promise<void>((resolve) => { answer = resolve; });
        await discard(page);
        await editor.click();
        await page.keyboard.type('More ');
        // Longer than auto-save waits
        await page.waitForTimeout(4000);
        // Typed so late that the editor has not reported it when the answer comes
        await page.keyboard.type('Late ');
        answer();
        await expect(button(page, 'Edit Story')).toBeVisible();
        await page.waitForTimeout(500);
        await expect(page.getByText('Old text', { exact: true })).toBeVisible();
        await button(page, 'Edit Story').click();
        await expect(editor).toHaveText('Old text');
        expect(server.puts.map(put => put.trim())).toEqual([expect.stringContaining('Mine'), 'Old text']);
    });

    /** Holds the answers to what `takes` picks (the request is not done meanwhile) until told how to answer. */
    async function hold(page: Page, takes: (route: Route) => boolean) {
        const held = { count: 0, answer: (() => {}) as (reply: (route: Route) => Promise<void>) => void };
        const reply = new Promise<(route: Route) => Promise<void>>((resolve) => { held.answer = resolve; });
        await page.route(url => url.pathname.startsWith(`/api/stories/${STORY.id}`), async (route) => {
            if (!takes(route)) return route.fallback();
            held.count++;
            return (await reply)(route);
        });
        return held;
    }
    const refused = (route: Route) => route.fulfill({ status: 500, json: { error: 'Try later' } });
    const toast = (page: Page, text: string) => page.locator('[data-sonner-toast]').filter({ hasText: text }).first();
    const isRemoval = (route: Route) => route.request().method() === 'DELETE' && route.request().url().includes('/media/');

    for (const outcome of ['is done', 'fails'] as const) {
        test(`a photo's slow removal, then a Discard that ${outcome}: only what was discarded is gone`, async ({ page }) => {
            await fakeApi(page);
            const server = await storyServer(page, `Old text\n\n![](/assets/${PHOTO})`);
            server.assets = [PHOTO];
            const editor = page.locator('[contenteditable="true"]');
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor.locator('img')).toBeAttached();
            const removal = await hold(page, isRemoval);
            await cursorAtEnd(editor.getByText('Old text'));
            await page.keyboard.type(' Mine');
            await expect.poll(() => server.puts.length, { timeout: 8000 }).toBe(1);
            await status(page, 'Saved');
            await page.locator('[data-scroll-x] > div').hover();
            await button(page, 'Remove photo').click();
            await button(page.getByRole('dialog'), 'Remove from story').click();
            await expect.poll(() => removal.count).toBe(1);
            await discard(page);
            server.fail = outcome === 'fails';
            removal.answer((route) => {
                const previous = `v${server.version++}`;
                server.assets = [];
                return route.fulfill({ json: { fileDeleted: false }, headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` } });
            });
            if (outcome === 'is done') {
                await expect(button(page, 'Edit Story')).toBeVisible();
                await expect(toast(page, 'Photo removed')).toBeVisible();
                await page.waitForTimeout(500);
                expect(server.content).toContain('Old text');
                expect(server.content).not.toContain('Mine');
            } else {
                await expect(toast(page, 'Failed to discard')).toBeVisible();
                server.fail = false;
                await expect.poll(() => server.content, { timeout: 8000 }).not.toContain(PHOTO);
                expect(server.content).toContain('Mine');
                await expect(editor).toContainText('Mine');
            }
        });
    }

    test('text kept after a Discard whose answer was lost is saved again', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.type('Mine ');
        await expect.poll(() => server.puts.length, { timeout: 8000 }).toBe(1);
        await status(page, 'Saved');
        server.loseAnswer = true;
        await discard(page);
        await expect(toast(page, 'Failed to discard')).toBeVisible();
        expect(server.content.trim()).toBe('Old text');
        server.loseAnswer = false;
        await expect(editor).toContainText('Mine');
        await status(page, 'Unsaved');
        await expect.poll(() => server.content, { timeout: 8000 }).toContain('Mine');
        await status(page, 'Saved');
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    for (const what of ['Delete', 'Discard'] as const) {
        for (const when of ['before', 'during'] as const) {
            test(`a photo added ${when} a ${what} that fails is said to be missing`, async ({ page }) => {
                await fakeApi(page);
                const server = await storyServer(page, 'Old text');
                const editor = page.locator('[contenteditable="true"]');
                await page.goto(`/stories/${STORY.id}?mode=edit`);
                await editor.click();
                await page.keyboard.type('Mine ');
                await expect.poll(() => server.puts.length, { timeout: 8000 }).toBe(1);
                await status(page, 'Saved');
                let uploads = 0;
                await page.route(url => url.pathname.endsWith('/media'), () => { uploads++; });
                const request = await hold(page, r => (what === 'Delete' ? r.request().method() === 'DELETE' : r.request().method() === 'PUT' && !r.request().url().endsWith('/media')));
                if (when === 'before') {
                    await paste(editor);
                    await expect.poll(() => uploads).toBe(1);
                }
                if (what === 'Discard') await discard(page);
                else {
                    await button(topBar(page), 'Delete').click();
                    await button(page.getByRole('dialog'), /^Delete/).click();
                }
                await expect.poll(() => request.count).toBe(1);
                if (when === 'during') await paste(editor);
                request.answer(refused);
                await expect(toast(page, `Failed to ${what.toLowerCase()}`)).toBeVisible();
                await expect(toast(page, 'Photo not added')).toBeVisible();
            });
        }
    }

    test('a deletion whose answer was lost is done by the next try', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, (route) => {
            if (route.request().method() !== 'DELETE' || server.deleted) return route.fallback();
            server.deleted = true;
            return route.abort('connectionreset');
        });
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        for (const said of ['Failed to delete story', 'Story deleted']) {
            await button(topBar(page), 'Delete').click();
            await button(page.getByRole('dialog'), /^Delete/).click();
            await expect(toast(page, said)).toBeVisible();
        }
        await page.waitForURL(/\/stories$/);
    });

    test('deleting a story while something typed is unsaved says only that, and going back does not show it', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        let answer = () => {};
        const held = new Promise<void>((resolve) => { answer = resolve; });
        let puts = 0;
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, async (route) => {
            if (route.request().method() === 'PUT') puts++;
            if (route.request().method() !== 'DELETE') return route.fallback();
            server.deleted = true;
            await held;
            return route.fulfill({ status: 204 });
        });
        await page.goto('/stories');
        await page.getByText('In the list', { exact: true }).click();
        await button(page, 'Edit Story').click();
        await page.locator('[contenteditable="true"]').click();
        await page.keyboard.type('Mine ');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
        await button(topBar(page), 'Delete').click();
        await button(page.getByRole('dialog'), /^Delete/).click();
        await expect.poll(() => server.deleted).toBe(true);
        // Longer than auto-save waits
        await page.waitForTimeout(4000);
        expect(puts).toBe(0);
        answer();
        await page.waitForURL(/\/stories$/);
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Story deleted' })).toBeVisible();
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Failed' })).toHaveCount(0);
        await page.goBack();
        await expect(page.getByRole('heading', { name: 'Story not found' })).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText('Old text')).toHaveCount(0);
    });

    test('typing after a mention in a saved story keeps it whole, wherever it is', async ({ page }) => {
        await fakeApi(page);
        const [first, second] = RELATIVES;
        const server = await storyServer(page, `@${first}\n\n@${second}`);
        await page.goto(`/stories/${STORY.id}`);
        await button(page, 'Edit Story').click();
        const editor = page.locator('[contenteditable="true"]');
        for (const n of [0, 1]) {
            const line = editor.locator('p').nth(n);
            // The end of the mention itself, not of the paragraph's empty space
            await line.locator('[data-mention-id]').click();
            await line.evaluate(async (e) => {
                // 20 ms after it gets the focus, the editor puts its own cursor back over one it
                // hasn't been told of yet: only a script is that quick, so let that pass first
                await new Promise((resolve) => { setTimeout(resolve, 50); });
                window.getSelection()!.selectAllChildren(e);
                window.getSelection()!.collapseToEnd();
            });
            await page.keyboard.type('went');
        }
        await button(page, 'Save').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(server.content.trim()).toBe(`@${first} went\n\n@${second} went`);
    });

    /** Shows the story from an old cached copy, in edit mode, with the new copy held until released. */
    async function editOldCopy(page: Page, server: Awaited<ReturnType<typeof storyServer>>) {
        await page.clock.install();
        await page.goto(`/stories/${STORY.id}`);
        await expect(page.getByText('Old text')).toBeVisible();
        await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
        await expect(page.getByText('An excerpt')).toBeVisible();
        byOther(server, 'Their text');
        let release = () => {};
        server.hold = new Promise<void>((resolve) => { release = resolve; });
        await page.clock.fastForward('02:00');
        await page.getByText('In the list', { exact: true }).click();
        await button(page, 'Edit Story').click();
        await expect(page.locator('[contenteditable="true"]')).toHaveText('Old text');
        return () => { server.hold = null; release(); };
    }

    test('a new copy leaves the cursor in the editor, its undo stops there, and the toolbar works', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        const release = await editOldCopy(page, server);
        const editor = page.locator('[contenteditable="true"]');
        await editor.click();
        release();
        await expect(editor).toHaveText('Their text');
        await expect(editor).toBeFocused();
        await page.keyboard.type('/x ');
        await expect(editor).toContainText('/x');
        for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z');
        await expect(editor).toHaveText('Their text');
        await editor.getByText('Their text').dblclick({ position: { x: 10, y: 12 } });
        await page.clock.runFor(1000);
        await page.locator('.milkdown-toolbar[data-show="true"] .toolbar-item').first().click();
        await expect(editor.locator('strong')).toHaveText('Their');
        expect(errors).toEqual([]);
    });

    test('a photo being added when a new copy comes stays in the text, and saving asks', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const errors: string[] = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        const editor = page.locator('[contenteditable="true"]');
        await expect(editor).toHaveText('Old text');
        byOther(server, 'Their text');
        let finish = () => {};
        const uploading = new Promise<void>((resolve) => { finish = resolve; });
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, async (route) => {
            await uploading;
            const previous = `v${server.version}`;
            server.version++;
            return route.fulfill({
                json: { ...STORY, content: server.content, _version: `v${server.version}`, metadata: { ...STORY.metadata, assets: [PHOTO] } },
                headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` },
            });
        });
        await editor.click();
        await editor.evaluate((e, bytes) => {
            const data = new DataTransfer();
            data.items.add(new File([new Uint8Array(bytes)], 'new.png', { type: 'image/png' }));
            e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        }, [...PNG_BYTES]);
        finish();
        await expect(editor.locator(`img[src*="${PHOTO}"]`)).toBeAttached();
        await expect(editor).toContainText('Old text');
        await expect(page.getByRole('dialog', { name: /Someone else changed/ })).toBeVisible({ timeout: 8000 });
        expect(errors).toEqual([]);
    });

    /** Has the page ask for the story again, as when the connection comes back. */
    async function refetch(page: Page) {
        await page.clock.fastForward('02:00');
        await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')); });
    }
    const paste = (editor: Locator) => editor.evaluate((e, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], 'new.png', { type: 'image/png' }));
        e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...PNG_BYTES]);
    const status = (page: Page, text: 'Saved' | 'Unsaved', timeout = 5000) => expect(page.getByText(text, { exact: true })).toBeVisible({ timeout });

    test('after a new copy: undo cannot bring the old text back, an edit back to the old text counts, the cursor stays', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        await page.clock.install();
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.press('Backspace');
        await page.keyboard.type('Mine');
        await status(page, 'Unsaved');
        await page.clock.fastForward('00:04');
        await expect.poll(() => server.puts.length).toBe(1);
        await status(page, 'Saved');
        byOther(server, 'Their text!');
        await refetch(page);
        await expect(editor).toHaveText('Their text!');
        for (let i = 0; i < 4; i++) await page.keyboard.press('ControlOrMeta+z');
        await expect(editor).toHaveText('Their text!');

        byOther(server, 'Their text!!');
        await refetch(page);
        await expect(editor).toHaveText('Their text!!');
        await cursorAtEnd(editor.locator('p').first());
        await page.keyboard.press('Backspace');
        await expect(editor).toHaveText('Their text!');
        await status(page, 'Unsaved');
        await page.clock.fastForward('00:04');
        await expect.poll(() => server.content.trim()).toBe('Their text!');
        await status(page, 'Saved');

        await editor.click();
        await editor.evaluate((e) => window.getSelection()!.collapse(e.querySelector('p')!.firstChild, 5));
        byOther(server, 'Their longer text');
        await refetch(page);
        await expect(editor).toHaveText('Their longer text');
        await page.keyboard.type('X');
        await expect(editor).toHaveText('TheirX longer text');
    });

    test('a copy that was not taken while editing is what the next edit starts from', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        const editThenBack = async (during: () => Promise<void>) => {
            Object.assign(server, { content: 'Old text', title: 'The mill story' });
            server.version++;
            await page.goto(`/stories/${STORY.id}`);
            await expect(page.getByText('Old text')).toBeVisible();
            await button(page, 'Edit Story').click();
            await expect(editor).toHaveText('Old text');
            byOther(server, 'Their text');
            await during();
            await page.goBack();
            await expect(button(page, 'Edit Story')).toBeVisible();
            await expect(page.getByText('Their text')).toBeVisible();
            await expect(page.getByText('Old text')).toHaveCount(0);
            await button(page, 'Edit Story').click();
            await editor.click();
            await page.keyboard.type('Mine');
            await button(page, 'Save').click();
            await expect.poll(() => server.content).toContain('Mine');
            expect(server.content).toContain('Their text');
        };
        // Saved with nothing typed, and the Conflict dialog closed
        await editThenBack(async () => {
            await button(page, 'Save').click();
            await expect(page.getByRole('dialog', { name: /Someone else changed/ })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
        });
        // Came while a photo was uploading, which then failed
        await page.clock.install();
        let fail = () => {};
        const uploading = new Promise<void>((resolve) => { fail = resolve; });
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, async (route) => { await uploading; return route.fulfill({ status: 500, json: { error: 'disk full' } }); });
        await editThenBack(async () => {
            await editor.click();
            await paste(editor);
            await status(page, 'Unsaved');
            await refetch(page);
            await page.waitForTimeout(300);
            await expect(editor).toHaveText('Old text');
            fail();
            await expect(page.locator('[data-sonner-toast]').first()).toContainText('Failed to upload');
            await expect(editor).toHaveText('Their text');
        });
    });

    test('a story deleted elsewhere can be left with Discard', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.type('One ');
        await expect.poll(() => server.puts.length, { timeout: 8000 }).toBe(1);
        await status(page, 'Saved');
        server.deleted = true;
        await page.keyboard.type('Two ');
        await status(page, 'Unsaved');
        await discard(page);
        await expect(page).toHaveURL(/\/stories$/);
        await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'deleted' }).first()).toBeVisible();
    });

    test("text composed after a mention, as phone keyboards do, isn't doubled or joined to it", async ({ page }) => {
        await fakeApi(page);
        const mention = `@${RELATIVES[0]}`;
        const server = await storyServer(page, mention);
        const editor = page.locator('[contenteditable="true"]');
        const keyboard = await page.context().newCDPSession(page);
        const compose = async (word: string, commit = word) => {
            for (let n = 1; n <= word.length; n++) await keyboard.send('Input.imeSetComposition', { text: word.slice(0, n), selectionStart: n, selectionEnd: n });
            await keyboard.send('Input.insertText', { text: commit });
        };
        const cases: Array<[string, () => Promise<void>, string]> = [
            ['saved at once', () => compose('went'), `${mention} went`],
            ['a space, then another word', async () => { await compose('went'); await page.keyboard.type(' '); await compose('home'); }, `${mention} went home`],
            ['the space composed too', async () => { await compose('went', 'went '); await compose('home'); }, `${mention} went home`],
            ['a full stop', async () => { await compose('went'); await page.keyboard.type('.'); }, `${mention} went.`],
            ['a new line', async () => { await compose('went'); await page.keyboard.press('Enter'); await compose('Then'); }, `${mention} went\n\nThen`],
            ['a space first', async () => { await page.keyboard.type(' '); await compose('went'); }, `${mention} went`],
        ];
        for (const [name, type, expected] of cases) {
            server.content = mention;
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor.locator('[data-mention-label]')).toBeVisible();
            await cursorAtEnd(editor.locator('p').first());
            await type();
            await button(page, 'Save').click();
            await expect(button(page, 'Edit Story')).toBeVisible();
            expect(server.content.trim(), name).toBe(expected);
        }
        // Undo takes the word and the space added before it together
        server.content = mention;
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await expect(editor.locator('[data-mention-label]')).toBeVisible();
        await cursorAtEnd(editor.locator('p').first());
        await compose('went');
        await expect(editor).toHaveText(`${mention} went`);
        await page.keyboard.press('ControlOrMeta+z');
        await expect(editor).toHaveText(mention);
    });

    test('Discard does not wait for an upload, and Save leaves only with every photo in the text', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        let answer: (route: Route) => Promise<void> = () => new Promise(() => {});
        let uploads = 0;
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, (route) => { uploads++; return answer(route); });
        const start = async () => {
            uploads = 0;
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor).toHaveText(server.content.trim());
            await editor.click();
            await paste(editor);
            await expect.poll(() => uploads).toBe(1);
        };
        // An upload that never answers: left by a link, and with an auto-save waiting behind it
        await start();
        await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
        await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
        await expect(page).toHaveURL(/\/stories$/);
        await start();
        await page.keyboard.type('Mine');
        await expect(page.getByText('Saving…', { exact: true })).toBeVisible({ timeout: 8000 });
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Old text');
        await expect(page.getByText('Old text')).toBeVisible();
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

        // Two photos, the second pasted while Save waits for the first
        const finish: Array<() => void> = [];
        answer = async (route) => {
            await new Promise<void>((resolve) => { finish.push(resolve); });
            const previous = `v${server.version}`;
            server.version++;
            return route.fulfill({
                json: { ...STORY, content: server.content, _version: `v${server.version}`, metadata: { ...STORY.metadata, assets: [server.version % 2 ? PHOTO : OTHER_PHOTO] } },
                headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` },
            });
        };
        await start();
        await button(page, 'Save').click();
        await paste(editor);
        finish[0]();
        await expect.poll(() => finish.length).toBe(2);
        finish[1]();
        await expect(button(page, 'Edit Story')).toBeVisible();
        for (const photo of [PHOTO, OTHER_PHOTO]) expect(server.content).toContain(photo);

        // One that fails: the text is saved, and the editor stays open to try again
        server.content = 'Old text';
        answer = async (route) => { await new Promise(resolve => setTimeout(resolve, 300)); return route.fulfill({ status: 500, json: { error: 'disk full' } }); };
        await start();
        await page.keyboard.type('Mine');
        await button(page, 'Save').click();
        await expect(page.locator('[data-sonner-toast]').first()).toContainText('Failed to upload photo');
        await expect.poll(() => server.content).toContain('Mine');
        await status(page, 'Saved');
        await expect(editor).toBeVisible();
    });

    test('Discard reverts although a photo it stopped had reached the server, but not over another change', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const errors: string[] = [];
        page.on('console', m => { if (m.type() === 'error' && /abort/i.test(m.text())) errors.push(m.text()); });
        const editor = page.locator('[contenteditable="true"]');
        let arrived = 0;
        // The story has the photo, but the answer never comes
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, () => { server.version++; arrived++; });
        const toasts = page.locator('[data-sonner-toast]');
        const start = async () => {
            server.content = 'Old text';
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor).toHaveText('Old text');
            await editor.click();
        };
        const typeAndSave = async () => {
            await page.keyboard.type('Mine');
            await expect.poll(() => server.content, { timeout: 8000 }).toContain('Mine');
            await status(page, 'Saved');
        };
        const addPhoto = async () => {
            const before = arrived;
            await paste(editor);
            await expect.poll(() => arrived).toBe(before + 1);
        };
        // Auto-saved, then the photo; and an auto-save waiting behind the photo
        for (const waiting of [false, true]) {
            await start();
            await typeAndSave();
            await addPhoto();
            if (waiting) {
                await page.keyboard.type('More');
                await expect(page.getByText('Saving…', { exact: true })).toBeVisible({ timeout: 8000 });
            }
            await discard(page);
            await expect(button(page, 'Edit Story')).toBeVisible();
            await expect.poll(() => server.content.trim(), String(waiting)).toBe('Old text');
            await expect(page.getByText('Old text')).toBeVisible();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect(toasts).toHaveCount(0);
        }
        expect(errors).toEqual([]);
        await start();
        await typeAndSave();
        await addPhoto();
        byOther(server, 'Their text');
        await discard(page);
        await expect(toasts.first()).toContainText('Not reverted');
        expect(server.content).toBe('Their text');
        await expect(page.getByText('Their text')).toBeVisible();
    });

    test('Discard reverts past the user\'s own photo when the story was fetched again since', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        await page.clock.install();
        const editor = page.locator('[contenteditable="true"]');
        const toasts = page.locator('[data-sonner-toast]');
        // The photo reaches the story each time; its answer never comes, or the connection breaks
        let breaks = false;
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, async (route) => {
            server.version++;
            if (breaks) await route.abort('connectionreset');
        });
        const fetchedAgain = async () => {
            const answer = page.waitForResponse(res => res.request().method() === 'GET' && new URL(res.url()).pathname === `/api/stories/${STORY.id}`);
            await refetch(page);
            await (await answer).finished();
        };
        for (const [name, broken, again, more] of [
            ['no answer', false, true, false], ['broken', true, true, false],
            ['broken, then more typed', true, true, true], ['broken, more typed at once', true, false, true],
        ] as const) {
            breaks = broken;
            server.content = 'Old text';
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor).toHaveText('Old text');
            await editor.click();
            await page.keyboard.type('Mine');
            await status(page, 'Unsaved');
            await page.clock.fastForward('00:04');
            await expect.poll(() => server.content, name).toContain('Mine');
            await status(page, 'Saved');
            const before = server.version;
            await paste(editor);
            await expect.poll(() => server.version, name).toBe(before + 1);
            if (broken) await expect(toasts.filter({ hasText: 'Failed to upload photo' })).toBeVisible();
            if (again) await fetchedAgain();
            if (more) {
                // Only a photo was added, by the user: the next save is no conflict either
                await page.keyboard.type('More');
                await status(page, 'Unsaved');
                await page.clock.fastForward('00:04');
                await expect.poll(() => server.content, name).toContain('More');
                await expect(page.getByRole('dialog')).toHaveCount(0);
            }
            await discard(page);
            await expect(button(page, 'Edit Story')).toBeVisible();
            await expect.poll(() => server.content.trim(), name).toBe('Old text');
            await expect(page.getByText('Old text')).toBeVisible();
            await expect(toasts.filter({ hasText: 'Not reverted' })).toHaveCount(0);
        }
    });

    for (const photo of [false, true]) {
        test(`Discard after a failed Overwrite${photo ? ' and then a photo' : ''} leaves the other version alone`, async ({ page }) => {
            await fakeApi(page);
            const server = await storyServer(page, 'Old text');
            // As the real server: a photo is added whatever the version
            await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, (route) => {
                const previous = `v${server.version}`;
                server.version++;
                return route.fulfill({
                    json: { ...STORY, content: server.content, _version: `v${server.version}`, metadata: { ...STORY.metadata, title: server.title, date: server.date ?? undefined, assets: [PHOTO] } },
                    headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` },
                });
            });
            const editor = page.locator('[contenteditable="true"]');
            const toasts = page.locator('[data-sonner-toast]');
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor).toHaveText('Old text');
            await editor.click();
            await page.keyboard.type('Mine');
            byOther(server, 'Their text');
            await button(page, 'Save').click();
            const conflict = page.getByRole('dialog', { name: 'Someone else changed this story' });
            await expect(conflict).toBeVisible();
            server.fail = true;
            await button(conflict, 'Overwrite with mine').click();
            await expect(toasts.filter({ hasText: 'Failed to save story' })).toBeVisible();
            if (photo) {
                // Auto-save keeps failing until Discard, so only the photo gets through
                await paste(editor);
                await expect(editor.locator('img').first()).toBeAttached();
            }
            await openDiscard(page);
            server.fail = false;
            await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
            await expect(toasts.filter({ hasText: 'Not reverted' })).toBeVisible();
            expect(server.content).toBe('Their text');
            expect(server.title).toBe('Their title');
            await expect(page.getByText('Their text')).toBeVisible();
        });
    }

    test('a save whose answer is lost is not taken for someone else\'s change', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        await page.clock.install();
        const editor = page.locator('[contenteditable="true"]');
        const toasts = page.locator('[data-sonner-toast]');
        const conflict = page.getByRole('dialog', { name: 'Someone else changed this story' });
        const lostSave = async (typed: string) => {
            server.loseAnswer = true;
            await page.keyboard.type(typed);
            await status(page, 'Unsaved');
            await page.clock.fastForward('00:04');
            await expect.poll(() => server.content).toContain(typed);
            await expect(toasts.filter({ hasText: 'Failed to save story' }).first()).toBeVisible();
            server.loseAnswer = false;
        };
        const start = async () => {
            Object.assign(server, { content: 'Old text', title: 'The mill story' });
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor).toHaveText('Old text');
            await editor.click();
            await lostSave('One');
        };

        // The next save goes through, and Discard still goes back to the start
        await start();
        await page.keyboard.type('Two');
        await status(page, 'Unsaved');
        await page.clock.fastForward('00:04');
        await expect.poll(() => server.content).toContain('Two');
        await status(page, 'Saved');
        await expect(conflict).toHaveCount(0);
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Old text');

        // Discard straight after it
        await start();
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Old text');
        await expect(toasts.filter({ hasText: 'Not reverted' })).toHaveCount(0);

        // Discard while still offline: the server may have the text, so it is no success
        await start();
        server.offline = true;
        await discard(page);
        await expect(toasts.filter({ hasText: 'Failed to discard' })).toBeVisible();
        await expect(editor).toContainText('One');
        server.offline = false;
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Old text');

        // A save after it that never arrived changes nothing about that
        await start();
        server.fail = true;
        await page.keyboard.type('Two');
        await status(page, 'Unsaved');
        await page.clock.fastForward('00:04');
        await expect(toasts.filter({ hasText: 'Failed to save story' }).first()).toBeVisible();
        server.fail = false;
        await button(page, 'Save').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(server.content).toContain('Two');

        // Removing a photo takes it out of the text too, in a save of its own
        const other = 'photo-2.jpg';
        server.assets = [other];
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media/${other}`, (route) => {
            const previous = `v${server.version}`;
            server.version++;
            server.assets = [];
            return route.fulfill({ json: { fileDeleted: false }, headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` } });
        });
        Object.assign(server, { content: `![](/assets/${other})\n\nOld text`, title: 'The mill story' });
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await expect(editor).toContainText('Old text');
        await editor.getByText('Old text').click();
        await lostSave('One');
        await page.getByRole('button', { name: 'Remove photo' }).click();
        await button(page.getByRole('dialog', { name: 'Remove photo?' }), 'Remove from story').click();
        await expect.poll(() => server.content).not.toContain(other);
        expect(server.content).toContain('One');
        await expect(toasts.filter({ hasText: 'changed' })).toHaveCount(0);

        // Someone else's change on top of it is still theirs
        await start();
        byOther(server, 'Their text');
        await button(page, 'Save').click();
        await expect(conflict).toBeVisible();
        expect(server.content).toBe('Their text');
    });

    test('a lost answer is known as such before the next save, however slow the git status is', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        // Every write has these asked for again; they never answer
        let slow = false;
        for (const path of ['/api/system/git-status', '/api/stats']) {
            await page.route(url => url.pathname === path, route => slow ? undefined : route.fallback());
        }
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await expect(editor).toHaveText('Old text');
        slow = true;
        server.loseAnswer = true;
        await editor.click();
        await page.keyboard.type('One');
        await expect.poll(() => server.content, { timeout: 8000 }).toContain('One');
        server.loseAnswer = false;
        await page.keyboard.type('Two');
        await expect.poll(() => server.content, { timeout: 8000 }).toContain('Two');
        await status(page, 'Saved');
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    test('Discard puts a date back as it was written', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const date = page.getByPlaceholder('Date (e.g. 15 Jun 1944)');
        for (const written of ['Summer 1944', '1901']) {
            server.date = written;
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(date).toHaveValue(written);
            await date.fill('1950');
            await expect.poll(() => server.date, { timeout: 8000 }).toContain('1950');
            await status(page, 'Saved');
            await discard(page);
            await expect(button(page, 'Edit Story')).toBeVisible();
            await expect.poll(() => server.date).toBe(written);
        }
    });

    test('a story\'s date can be removed, and Discard removes one that was added', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const date = page.getByPlaceholder('Date (e.g. 15 Jun 1944)');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await expect(date).toHaveValue('1901');
        await date.fill('');
        await button(page, 'Save').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(server.date).toBeNull();
        await button(page, 'Edit Story').click();
        await expect(date).toHaveValue('');
        await date.fill('1950');
        await expect.poll(() => server.date, { timeout: 8000 }).toContain('1950');
        await status(page, 'Saved');
        await discard(page);
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.date).toBeNull();
    });

    test('a save under way when Discard is confirmed does not save again after the revert', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, () => {});
        const editor = page.locator('[contenteditable="true"]');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await expect(editor).toHaveText('Old text');
        await editor.click();
        let release = () => {};
        server.holdPut = new Promise<void>((resolve) => { release = resolve; });
        await page.keyboard.type('One');
        const sent = page.waitForRequest(request => request.method() === 'PUT');
        await button(page, 'Save').click();
        await sent;
        await editor.click();
        await page.keyboard.type('Two');
        // A photo on its way lets the user discard during the save
        await paste(editor);
        await discard(page);
        release();
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.puts.length).toBeGreaterThanOrEqual(2);
        // Room for a third save, which must not come
        await page.waitForTimeout(500);
        expect(server.puts.map(text => text.trim())).toEqual([expect.stringContaining('One'), 'Old text']);
        await expect(page.getByText('Old text')).toBeVisible();
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    });

    test('Save does not leave while Discard is being asked about', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        let finish = () => {};
        const uploading = new Promise<void>((resolve) => { finish = resolve; });
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, async (route) => {
            await uploading;
            const previous = `v${server.version}`;
            server.version++;
            return route.fulfill({
                json: { ...STORY, content: server.content, _version: `v${server.version}`, metadata: { ...STORY.metadata, assets: [PHOTO] } },
                headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` },
            });
        });
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.type('Mine');
        await paste(editor);
        await button(page, 'Save').click();
        await openDiscard(page);
        finish();
        await expect.poll(() => server.content).toContain('Mine');
        await expect(page.getByText('Saving…', { exact: true })).toHaveCount(0);
        await button(page.getByRole('dialog', { name: 'Discard changes?' }), 'Discard').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        await expect.poll(() => server.content.trim()).toBe('Old text');
    });

    test('reloading asks only when something would be lost', async ({ page }) => {
        // Chromium asks only on a page the user has touched, and only then is there a dialog
        const reload = async (path: string, change: (editor: Locator) => Promise<void>, role: Role = 'admin') => {
            await page.unrouteAll({ behavior: 'ignoreErrors' });
            await fakeApi(page, role);
            const server = await storyServer(page, 'Old text');
            const asked: string[] = [];
            const onDialog = (d: Dialog) => { asked.push(d.type()); void d.accept(); };
            page.on('dialog', onDialog);
            await page.goto(path);
            await page.getByText(path.includes('new') ? 'New Story' : 'Old text').first().click();
            await change(page.locator('[contenteditable="true"]'));
            await page.reload();
            page.off('dialog', onDialog);
            return { asked, server };
        };
        const story = `/stories/${STORY.id}`;
        const nothing = async () => {};
        const type = async (editor: Locator) => { await editor.click(); await page.keyboard.type('X'); };
        for (const role of ['admin', 'viewer', 'guest'] as const) {
            expect((await reload(story, nothing, role)).asked, `${role} reading`).toEqual([]);
        }
        expect((await reload(`${story}?mode=edit`, nothing)).asked, 'editing, nothing typed').toEqual([]);
        expect((await reload('/stories/new', nothing)).asked, 'a new story, nothing typed').toEqual([]);
        expect((await reload(`${story}?mode=edit`, type)).asked, 'just typed').toEqual(['beforeunload']);
        expect((await reload('/stories/new', type)).asked, 'typed in a new story').toEqual(['beforeunload']);
        // Once it is saved, or discarded and only read again, no more
        expect((await reload(`${story}?mode=edit`, async (editor) => { await type(editor); await status(page, 'Unsaved'); await status(page, 'Saved', 10_000); })).asked, 'auto-saved').toEqual([]);
        expect((await reload(`${story}?mode=edit`, async (editor) => { await type(editor); await button(page, 'Save').click(); await expect(button(page, 'Edit Story')).toBeVisible(); })).asked, 'saved').toEqual([]);
        expect((await reload(`${story}?mode=edit`, async (editor) => { await type(editor); await discard(page); await expect(button(page, 'Edit Story')).toBeVisible(); })).asked, 'discarded').toEqual([]);
    });

    test('a photo whose new story cannot be created says so', async ({ page }) => {
        await fakeApi(page);
        await page.route(url => url.pathname === '/api/stories', route => route.request().method() === 'POST' ? route.fulfill({ status: 500, json: { error: 'disk full' } }) : route.fallback());
        await page.goto('/stories/new');
        await page.getByPlaceholder('Story title…').fill('A title');
        const editor = page.locator('[contenteditable="true"]');
        await editor.click();
        await paste(editor);
        await expect(page.locator('[data-sonner-toast]').first()).toContainText('Failed to upload photo');
    });

    test('leaving asks while a photo uploads and right after typing', async ({ page }) => {
        await fakeApi(page);
        await storyServer(page, 'Old text');
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, () => {});
        const editor = page.locator('[contenteditable="true"]');
        for (const change of ['type', 'paste']) {
            await page.goto(`/stories/${STORY.id}?mode=edit`);
            await expect(editor).toHaveText('Old text');
            await editor.click();
            if (change === 'paste') {
                await paste(editor);
                await status(page, 'Unsaved');
            }
            // In one step, so well within the editor's delay
            await page.evaluate((type) => {
                if (type) document.execCommand('insertText', false, 'X');
                return new Promise<void>(resolve => setTimeout(() => { (document.querySelector('a[aria-label="Back to Stories"]') as HTMLElement).click(); resolve(); }, 20));
            }, change === 'type');
            await expect(page.getByRole('dialog', { name: 'Discard changes?' }), change).toBeVisible();
        }
    });

    test('Create waits for a photo on its way, and makes one story', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, '');
        let creates = 0;
        let release = () => {};
        const held = new Promise<void>((resolve) => { release = resolve; });
        await page.route(url => url.pathname === '/api/stories', async (route) => {
            if (route.request().method() !== 'POST') return route.fallback();
            creates++;
            await held;
            server.content = route.request().postDataJSON().content;
            return route.fulfill({ status: 201, json: { ...STORY, content: server.content, _version: `v${server.version}` } });
        });
        await page.route(url => url.pathname === `/api/stories/${STORY.id}/media`, async (route) => {
            await new Promise(resolve => setTimeout(resolve, 300));
            const previous = `v${server.version}`;
            server.version++;
            return route.fulfill({
                json: { ...STORY, content: server.content, _version: `v${server.version}`, metadata: { ...STORY.metadata, assets: [PHOTO] } },
                headers: { ETag: `"v${server.version}"`, 'X-Previous-Version': `"${previous}"` },
            });
        });
        await page.goto('/stories/new');
        await page.getByPlaceholder('Story title…').fill('A title');
        const editor = page.locator('[contenteditable="true"]');
        await editor.click();
        await page.keyboard.type('Some words');
        await paste(editor);
        await expect.poll(() => creates).toBe(1);
        await button(page, 'Create').click();
        release();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(creates).toBe(1);
        expect(server.content).toContain('Some words');
        expect(server.content).toContain(PHOTO);
    });

    test('what is typed while Save or Create is on its way is saved too', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        const editor = page.locator('[contenteditable="true"]');
        let release = () => {};
        let held = new Promise<void>((resolve) => { release = resolve; });
        let requests = 0;
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, async (route) => {
            if (route.request().method() === 'PUT') { requests++; await held; }
            return route.fallback();
        });
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.click();
        await page.keyboard.type('One ');
        await button(page, 'Save').click();
        await expect.poll(() => requests).toBe(1);
        await page.keyboard.press('Shift+Tab');
        await editor.click();
        await page.keyboard.type('Two ');
        release();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(server.content).toContain('One');
        expect(server.content).toContain('Two');

        held = new Promise<void>((resolve) => { release = resolve; });
        let creating = false;
        await page.route(url => url.pathname === '/api/stories', async (route) => {
            if (route.request().method() !== 'POST') return route.fallback();
            creating = true;
            await held;
            server.content = route.request().postDataJSON().content;
            return route.fulfill({ status: 201, json: { ...STORY, content: server.content, _version: `v${server.version}` } });
        });
        await page.goto('/stories/new');
        await page.getByPlaceholder('Story title…').fill('A title');
        await editor.click();
        await page.keyboard.type('Three ');
        await button(page, 'Create').click();
        await expect.poll(() => creating).toBe(true);
        await editor.click();
        await page.keyboard.type('Four ');
        release();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(server.content).toContain('Three');
        expect(server.content).toContain('Four');
    });

    test('a story whose refresh fails stays on screen, being edited or not', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, 'Old text');
        let gets = 0;
        let failing = false;
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, (route) => {
            if (!failing || route.request().method() !== 'GET') return route.fallback();
            gets++;
            return route.fulfill({ status: 500, json: { error: 'disk full' } });
        });
        const release = await editOldCopy(page, server);
        release();
        await expect(page.locator('[contenteditable="true"]')).toHaveText('Their text');
        await button(page, 'Save').click();
        await topBar(page).getByRole('link', { name: 'Back to Stories' }).click();
        await expect(page.getByText('An excerpt')).toBeVisible();
        failing = true;
        await page.clock.fastForward('02:00');
        await page.getByText('In the list', { exact: true }).click();
        // The first try and its retries
        for (let i = 0; i < 8; i++) { await page.clock.fastForward('00:10'); await page.waitForTimeout(50); }
        expect(gets).toBeGreaterThan(1);
        await expect(page.getByText('Their text')).toBeVisible();
        await button(page, 'Edit Story').click();
        await expect(page.locator('[contenteditable="true"]')).toHaveText('Their text');
    });

    test('text saved right after it is typed in an empty story is shown', async ({ page }) => {
        await fakeApi(page);
        const server = await storyServer(page, '');
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await page.locator('[contenteditable="true"]').click();
        await page.keyboard.insertText('Quick words');
        await button(page, 'Save').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(server.content).toContain('Quick words');
        await expect(page.getByText('Quick words')).toBeVisible();
    });

    test('typing after the person a new story starts with keeps the mention whole', async ({ page }) => {
        await fakeApi(page);
        let created: { content: string; people: string[] } | null = null;
        await page.route(url => url.pathname === '/api/stories', (route) => {
            if (route.request().method() !== 'POST') return route.fulfill({ json: { stories: [], totalCount: 0 } });
            created = route.request().postDataJSON();
            return route.fulfill({ status: 201, json: { ...STORY, content: created!.content } });
        });
        await page.goto(`/stories/new?person=${RELATIVES[0]}`);
        const editor = page.locator('[contenteditable="true"]');
        await expect(editor.locator('[data-mention-id]')).toBeVisible();
        await page.getByPlaceholder('Story title…').fill('A title');
        await cursorAtEnd(editor.locator('p').first());
        await page.keyboard.type('went home');
        await expect(editor.locator('[data-mention-id]')).toHaveAttribute('data-mention-id', RELATIVES[0]);
        await button(page, 'Create').click();
        await expect.poll(() => created).not.toBeNull();
        expect(created!.people).toEqual([RELATIVES[0]]);
        expect(created!.content.trim()).toBe(`@${RELATIVES[0]} went home`);

        // With nothing typed after it, only the mention is saved
        created = null;
        await page.goto(`/stories/new?person=${RELATIVES[0]}`);
        await expect(editor.locator('[data-mention-id]')).toBeVisible();
        await page.getByPlaceholder('Story title…').fill('A title');
        await button(page, 'Create').click();
        await expect.poll(() => created).not.toBeNull();
        expect(created!.content.trim()).toBe(`@${RELATIVES[0]}`);
    });

    test('opening a story to edit it changes and saves nothing until something is typed', async ({ page }) => {
        await fakeApi(page);
        const content = [
            'Plain text with **bold** and a [link](https://example.com).', '* one\n* two\n  * nested', '- dash', '3. three\n4. four',
            '- [ ] to do\n- [x] done', '| a | b |\n| - | - |\n| 1 | 2 |', '> A quote', `Met @${RELATIVES[0]} at the mill_house.`, `![](/assets/${PHOTO})`, '***', 'Hard  \nbreak',
        ].join('\n\n');
        const saved: string[] = [];
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, (route) => {
            if (route.request().method() === 'PUT') saved.push(route.request().postDataJSON().content);
            return route.fulfill({ json: { ...STORY, content } });
        });
        const editor = page.locator('[contenteditable="true"]');
        for (const how of ['link', 'button']) {
            await page.goto(`/stories/${STORY.id}${how === 'link' ? '?mode=edit' : ''}`);
            if (how === 'button') {
                await expect(page.getByText('Plain text with')).toBeVisible();
                await button(page, 'Edit Story').click();
            }
            await expect(editor).toContainText('Plain text with');
            await editor.getByText('Plain text with').click();
            // Longer than the auto-save's 3 s
            await page.waitForTimeout(3600);
            await expect(page.getByText('Saved', { exact: true }), how).toBeVisible();
            expect(saved, how).toEqual([]);
        }
        // The first thing typed counts, right after loading too
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor.getByText('Plain text with').click();
        await page.keyboard.type('X');
        await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
    });

    test('turning the phone mid-edit keeps the text, the cursor and the scroll position', async ({ page }) => {
        await fakeApi(page);
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.request().method() === 'PUT' ? new Promise(() => {}) : route.fulfill({ json: STORY }));
        await page.setViewportSize(PHONE);
        await editStory(page);
        const editor = page.locator('[contenteditable="true"]');
        await page.getByPlaceholder('Story title…').fill('Typed title');
        await cursorAtEnd(editor.getByText('Line 5 of'));
        await page.keyboard.type(' First part');
        const body = page.getByTestId('page-body');
        const top = await body.evaluate((e) => { e.scrollTop = 200; return e.scrollTop; });
        await resize(page, PHONE_TURNED);
        expect(await body.evaluate(e => e.scrollTop)).toBe(top);
        await expect(editor).toBeFocused();
        await page.keyboard.type(', second part');
        await resize(page, PHONE);
        await expect(editor).toContainText('First part, second part');
        await expect(page.getByPlaceholder('Story title…')).toHaveValue('Typed title');
    });

    test('the footer while saving, after a failed save, and for a new story without a title', async ({ page }) => {
        await fakeApi(page);
        let answer: (route: Route) => Promise<void> = async () => {};
        let release = () => {};
        const held = new Promise<void>((r) => { release = r; });
        answer = async (route) => { await held; await route.fulfill({ status: 500, json: { error: 'disk full' } }); };
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.request().method() === 'PUT' ? answer(route) : route.fulfill({ json: STORY }));
        await page.setViewportSize(PHONE);
        await editStory(page);
        await page.getByPlaceholder('Story title…').fill('Will fail');
        await button(footer(page), 'Save').click();
        for (const name of ['Save', 'Discard']) await expect(button(footer(page), name)).toBeDisabled();
        release();
        await expect(page.locator('[data-sonner-toast]').first()).toContainText('Failed to save story');
        for (const name of ['Save', 'Discard']) await expect(button(footer(page), name)).toBeEnabled();
        await still(page);
        // The toast is at the top: a tap on Save reaches it
        await button(footer(page), 'Save').click({ trial: true });
        await expect(page.getByPlaceholder('Story title…')).toHaveValue('Will fail');

        await page.goto('/stories/new');
        await expect(button(footer(page), 'Create')).toBeDisabled();
        await page.getByPlaceholder('Story title…').fill('A title');
        await expect(button(footer(page), 'Create')).toBeEnabled();
        await expect(button(topBar(page), 'More actions')).toHaveCount(0);
    });

    test('no footer for a reader, whatever the role', async ({ page }) => {
        await fakeApi(page, 'guest');
        await page.setViewportSize(PHONE);
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await expect(page.getByText('Line 0 of')).toBeVisible();
        await expect(footer(page)).toHaveCount(0);
        await expect(page.locator('[contenteditable="true"]')).toHaveCount(0);
    });
});

test.describe('editing by touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

    test('the @mention list and the formatting toolbar stay on screen and work by tap', async ({ page }) => {
        await fakeApi(page);
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.request().method() === 'PUT' ? new Promise(() => {}) : route.fulfill({ json: STORY }));
        await editStory(page);
        const editor = page.locator('[contenteditable="true"]');
        const inside = async (l: Locator) => {
            await still(page);
            const b = (await l.boundingBox())!;
            expect(b.x).toBeGreaterThanOrEqual(0);
            expect(b.x + b.width).toBeLessThanOrEqual(PHONE.width);
            expect(b.y).toBeGreaterThanOrEqual(0);
            expect(b.y + b.height).toBeLessThanOrEqual((await footer(page).boundingBox())!.y);
        };

        // At the right end of a line, then at the bottom of the screen
        const list = page.locator('[data-mention-list]');
        await cursorAtEnd(editor.getByText('Line 3 of'), 'tap');
        await page.keyboard.type(' and the old weir with @Fou');
        await expect(list).toBeVisible();
        await inside(list);
        // The arrow keys keep the chosen person in view
        for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowDown');
        await expect(list.getByRole('button').nth(7)).toBeInViewport();
        expect(await list.evaluate(e => e.getBoundingClientRect().bottom - e.lastElementChild!.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(-1);
        await list.getByRole('button').nth(1).tap();
        await expect(editor.locator('[data-mention-id="N_dlg-found-1"]')).toBeVisible();
        await expect(list).toHaveCount(0);

        const low = editor.getByText('Line 9 of');
        await low.evaluate((e) => {
            const body = e.closest('[data-testid=page-body]')!;
            body.scrollTop += e.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom + 4;
        });
        await cursorAtEnd(low, 'tap');
        await page.keyboard.type(' @Fou');
        await expect(list).toBeVisible();
        await inside(list);
        await page.keyboard.press('Escape');

        // Select a word: the toolbar appears, and Bold works
        await editor.getByText('Line 12 of').scrollIntoViewIfNeeded();
        await editor.getByText('Line 12 of').dblclick({ position: { x: 10, y: 12 } });
        const toolbar = page.locator('.milkdown-toolbar[data-show="true"]');
        await expect(toolbar).toBeVisible();
        await inside(toolbar);
        // The link field is at least 16 px too
        await toolbar.locator('.toolbar-item').last().tap();
        const link = page.getByPlaceholder('Paste link...');
        await expect(link).toBeVisible();
        expect(await smallFields(page)).toEqual([]);
        await inside(link);
        await page.keyboard.press('Escape');
        // Another line: a double click on the same word again could count as a triple one
        await editor.getByText('Line 13 of').dblclick({ position: { x: 10, y: 12 } });
        await expect(toolbar).toBeVisible();
        await toolbar.locator('.toolbar-item').first().tap();
        await expect(editor.locator('strong')).toHaveText('Line');
    });
});

// ── 16 px everywhere ──────────────────────────────────────────────────────

/** Every text field, select and editable area on screen below 16 px, by its name. */
const smallFields = (page: Page) => page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=hidden]), textarea, select, [contenteditable=true], [contenteditable=true] :is(h1, h2, h3, h4, h5, h6, p, li, code, td)')]
        .filter(f => f.getClientRects().length && parseFloat(getComputedStyle(f).fontSize) < 16)
        .map(f => f.getAttribute('aria-label') || f.getAttribute('placeholder') || f.id || f.tagName));
/** How many there are, so a check can't pass on a page with none. */
const fieldCount = (page: Page) => page.locator('input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=hidden]), textarea, select, [contenteditable=true]').filter({ visible: true }).count();

const FIELD_PAGES: Array<{ name: string; fields: number; open: (page: Page) => Promise<void> }> = [
    { name: 'People', fields: 1, open: async (page) => { await page.goto('/people'); await expect(page.getByRole('link', { name: /Ottilie/ })).toBeVisible(); } },
    { name: 'Stories', fields: 1, open: async (page) => { await page.goto('/stories'); await expect(page.getByTestId('page-toolbar')).toBeVisible(); } },
    { name: 'Assets', fields: 1, open: async (page) => { await page.goto('/assets'); await expect(page.getByTestId('page-toolbar')).toBeVisible(); } },
    { name: 'Search', fields: 1, open: async (page) => { await page.goto('/search?q=Found'); await expect(page.getByText(/Person0/)).toBeVisible(); } },
    { name: 'Settings', fields: 4, open: async (page) => { await openSettings(page); await expect(page.getByRole('list', { name: 'Users' })).toBeVisible(); } },
    { name: 'Graph', fields: 2, open: async (page) => { await page.goto('/'); await expect(page.getByPlaceholder('Focal person…')).toBeAttached(); } },
    { name: 'Map', fields: 1, open: async (page) => { await page.goto('/map'); await expect(page.locator('input[placeholder="Focal person…"]').first()).toBeAttached(); } },
    { name: 'the person page: name and tag', fields: 3, open: async (page) => { await gotoPerson(page, 'Profile'); await page.getByTitle('Click to edit name').click(); await button(page, 'Add').click(); } },
    { name: 'the notebook', fields: 1, open: async (page) => { await gotoPerson(page, 'Notebook'); await button(page, 'Edit').click(); await expect(page.locator('[contenteditable=true]')).toBeVisible(); } },
    { name: 'the story editor', fields: 4, open: editStory },
    {
        name: 'the lightbox', fields: 5, open: async (page) => {
            await page.goto('/assets');
            await openTile(page, PHOTO, 'View details');
            const details = page.getByTestId('lightbox-details');
            for (const name of [PHOTO, 'Add date…', 'Add location…', 'By the river']) await details.getByRole('button', { name, exact: true }).click();
        },
    },
];

for (const { name, fields, open } of FIELD_PAGES) {
    test(`every field is at least 16 px on phones: ${name}`, async ({ page }) => {
        await fakeApi(page);
        await page.setViewportSize(PHONE);
        await open(page);
        await expect.poll(() => fieldCount(page), 'fields on the page').toBeGreaterThanOrEqual(fields);
        expect(await smallFields(page)).toEqual([]);
    });
}

test('every field is at least 16 px on phones: each event type', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await openEvent(page);
    let current = 'Occupation';
    for (const type of ['Marriage', 'Death', 'Education', 'Census', 'Military Service', 'Other']) {
        await dialog(page).getByRole('button', { name: current, exact: true }).click();
        expect(await smallFields(page), 'the event type search').toEqual([]);
        await page.getByRole('option', { name: type, exact: true }).click();
        current = type;
        expect(await smallFields(page), type).toEqual([]);
    }
});

test('the login page\'s fields are at least 16 px on phones', async ({ page }) => {
    await page.route(url => url.pathname === '/api/auth/session', route => route.fulfill({ json: { authEnabled: true, username: null, role: null, guestAccess: false, sessionExpired: false } }));
    await page.setViewportSize(PHONE);
    await page.goto('/');
    await expect.poll(() => fieldCount(page)).toBe(2);
    expect(await smallFields(page)).toEqual([]);
});
