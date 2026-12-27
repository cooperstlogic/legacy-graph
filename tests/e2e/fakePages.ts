import { expect, type Locator, type Page } from '@playwright/test';

// Faked API responses and the way to every dialog, shared by dialogs.test.ts, touch.test.ts
// and touch-targets.test.ts. Nothing is written, and the content (invented, with long unbroken
// names and many rows) is the same on every run.

export const PHONE = { width: 390, height: 844 };
export const PHONE_TURNED = { width: 844, height: 390 };
/** About what is left of a phone's screen above its keyboard. */
export const SHORT = { width: 390, height: 480 };
export const BELOW_MD = { width: 767, height: 900 };
export const MD = { width: 768, height: 900 };
export const DESKTOP = { width: 1440, height: 900 };
export type Size = { width: number; height: number };

export const PNG_BYTES = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

// ── Fake content (invented) ───────────────────────────────────────────────

export const UNBROKEN = 'x'.repeat(160);
export const LONG_TEXT = Array.from({ length: 60 }, (_, i) => `Line ${i} of the notes about the mill by the river.`).join('\n\n');
export const PHOTO = 'mill-photo.png';
export const OTHER_PHOTO = `${UNBROKEN.slice(0, 80)}.png`;
export const PERSON_ID = 'N_dlg-main';
export const RELATIVES = Array.from({ length: 12 }, (_, i) => `N_dlg-rel-${i}`);
export const person = (id: string, first: string, last: string, more: object = {}) => ({
    version: '5.1', id, names: [{ first, last, primary: true }], sex: 'F', tags: [], assets: [], events: [],
    relationships: { parents: [] }, scrapbook_md: '', timeline: [], _version: 'v1',
    _computed: { currentSpouse: null, siblings: [], children: [], allSpouses: [] }, ...more,
});
export const EVENT = {
    id: 'evt-dlg', type: 'occupation', date: '1901', sort_date: '1901-01-01', title: 'Miller', organization: 'The old mill',
    description: 'Ran the mill', assets: [PHOTO], location: { name: 'Millbrook' },
};
export const MAIN = person(PERSON_ID, 'Ottilie', 'Dialogue', {
    assets: [PHOTO, OTHER_PHOTO], events: [EVENT], timeline: [{ type: 'occupation', sort_date: '1901-01-01', data: EVENT }],
    relationships: { parents: [{ id: RELATIVES[0], type: 'biological' }, { id: RELATIVES[1], type: 'biological' }] },
    _computed: { currentSpouse: null, siblings: [], children: RELATIVES.slice(2), allSpouses: [] },
});
export const asset = (filename: string, people: string[] = []) => ({
    filename, size: 1234, mimeType: 'image/png', isOrphan: people.length === 0, metadata: { name: filename, description: 'By the river' },
    referencedBy: { people, stories: [], events: [] },
});
export const ASSETS = [asset(PHOTO, [PERSON_ID, ...RELATIVES]), asset(OTHER_PHOTO, [PERSON_ID]), ...Array.from({ length: 40 }, (_, i) => asset(`other-${i}.png`))];
export const STORY = {
    id: 'dlg-story', content: LONG_TEXT, mentions: [], _version: 'v1',
    metadata: { title: 'The mill story', date: '1901', private: false, people: [], tags: [], assets: [PHOTO, OTHER_PHOTO] },
};
export const COMMIT = {
    hash: 'abc1234', fullHash: 'abc1234'.padEnd(40, '0'), message: 'A commit', author: 'Tester', email: 'tester@example.com',
    filesChanged: 1, timestamp: Date.UTC(2020, 0, 1),
};
export const USERS = [{ username: 'tester', role: 'admin', email: null }, { username: `u${UNBROKEN.slice(0, 60)}`, role: 'editor', email: null }];
export const GEOCODE = Array.from({ length: 40 }, (_, i) => ({
    locationString: i === 0 ? UNBROKEN : `Old Mill Lane ${i}, Millbrook`,
    occurrences: [{ personId: PERSON_ID, personName: 'Ottilie Dialogue', eventId: `e${i}`, eventType: 'birth' }],
    match: { place: { name: 'Millbrook', lat: 1.5, lng: 2.5 }, confidence: 'high', siteName: null },
}));

export type Role = 'admin' | 'editor' | 'viewer' | 'guest';

/** Serves the content above. Writes succeed and change nothing, unless a test says otherwise. */
export async function fakeApi(page: Page, role: Role = 'admin') {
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

// ── Fake content for the lists and charts ─────────────────────────────────

export const PEOPLE = Array.from({ length: 60 }, (_, i) => ({
    id: i < RELATIVES.length ? RELATIVES[i] : `N_dlg-row-${i}`, names: [{ first: 'Listed', last: `Person${i}`, primary: true }], sex: 'F',
    birthDate: '1901', deathDate: '1970', tags: i ? [] : ['miller', 'river'], assetCount: 1,
}));
export const STORIES = Array.from({ length: 6 }, (_, i) => ({
    id: i ? `story-${i}` : STORY.id, title: `The mill story, part ${i}`, date: '1901', people: RELATIVES.slice(0, 4), excerpt: 'By the river.',
    firstAsset: i % 2 ? undefined : PHOTO, private: i === 1, place: { name: 'Millbrook' },
}));
const NODES = Array.from({ length: 15 }, (_, i) => ({
    id: i ? `N_dlg-row-${i}` : PERSON_ID, label: i ? `Person Number${i}` : 'Ottilie Dialogue', sex: i % 2 ? 'M' : 'F',
    birthYear: 1950 - 30 * Math.floor(Math.log2(i + 1)), deathYear: null, birthPlace: null, deathPlace: null, primaryAsset: null,
}));
const EDGES = NODES.slice(1).map((n, i) => ({ source: NODES[Math.floor(i / 2)].id, target: n.id, type: 'parent_child' }));
const MAP_EVENTS = Array.from({ length: 6 }, (_, i) => ({
    id: `event-${i}`, person_id: NODES[i].id, person_name: NODES[i].label, type: 'birth', lat: 64.15, lng: -21.94,
    sort_date: `${1850 + i * 10}-01-01`, sort_end_date: null, has_assets: false, place_name: 'Millbrook',
}));

/** fakeApi's content, with full lists, a tree and events on the map. */
export async function fakePages(page: Page, role: Role = 'admin') {
    await fakeApi(page, role);
    const json = (path: string, body: unknown) => page.route(url => url.pathname === path, route => route.fulfill({ json: body }));
    await json('/api/people', { people: PEOPLE.slice(0, 50), totalCount: PEOPLE.length });
    await json('/api/stories', { stories: STORIES, totalCount: STORIES.length });
    await json('/api/graph', { nodes: NODES, edges: EDGES });
    await json('/api/map/events', { events: MAP_EVENTS, extent: { minDate: '1850-01-01', maxDate: '1980-01-01', bbox: [-22, 64, -21, 65] } });
    await json('/api/places/search', [{ name: 'Millbrook', lat: 1.5, lng: 2.5 }, { name: 'Millbrook Falls', lat: 1.6, lng: 2.5 }]);
}

// ── Helpers ───────────────────────────────────────────────────────────────

export const topBar = (page: Page) => page.getByRole('banner');
export const button = (scope: Page | Locator, name: string | RegExp) => scope.getByRole('button', { name, exact: true });
/** The dialog in front. */
export const dialog = (page: Page) => page.locator('[role=dialog], [role=alertdialog]').last();

/** Waits until the page's animations (a sheet sliding in) are over. */
export async function still(page: Page) {
    await page.evaluate(async () => {
        const frame = () => new Promise(r => requestAnimationFrame(r));
        await frame(); await frame();
        const running = document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity);
        await Promise.allSettled(running.map(a => a.finished));
        await frame();
    });
}

/** Waits until an open menu closes on a press outside it: Radix starts listening for one in a
 *  timer after the menu is on the page. */
export async function menuReady(page: Page) {
    await expect(page.getByRole('menu')).toBeVisible();
    await still(page);
    await page.evaluate(() => new Promise(r => setTimeout(r)));
}

export async function resize(page: Page, size: Size) {
    await page.setViewportSize(size);
    await still(page);
}

/** Opens the person, at a phone's tab or where that is at the page's width: in a column of its
 *  own, or in the Context column or drawer. */
export async function gotoPerson(page: Page, tab?: 'Profile' | 'Timeline' | 'Media' | 'Notebook' | 'More') {
    await page.goto(`/people/${PERSON_ID}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Ottilie Dialogue' })).toBeVisible();
    const { width } = page.viewportSize()!;
    if (!tab || (width >= 768 && (tab === 'Profile' || tab === 'Timeline'))) return;
    if (width >= 768 && width < 1280) await button(page, 'Context').click();
    const wide = { Media: 'Assets', More: 'GEDCOM' } as Record<string, string>;
    await page.getByRole('tab', { name: width < 768 ? tab : wide[tab] ?? tab, exact: true }).click();
}

export async function openEvent(page: Page) {
    await gotoPerson(page, 'Timeline');
    await page.getByRole('button', { name: /Occupation/ }).click();
    await expect(page.getByRole('dialog', { name: 'Edit Event' })).toBeVisible();
}

/** Opens a photo from its tile: with a mouse by the button that shows on hover, on a touch screen
 *  by the photo itself. */
export async function openTile(page: Page, filename: string, title: string) {
    const open = page.getByRole('button', { name: title });
    const tile = page.locator('.group', { has: page.locator(`img[src="/assets/${filename}"]`) }).filter({ has: open }).first();
    await tile.hover();
    await tile.getByRole('button', { name: title }).click();
    await expect(page.getByTestId('lightbox-details')).toBeVisible();
}

export async function openPersonLightbox(page: Page) {
    await gotoPerson(page, 'Media');
    await openTile(page, PHOTO, 'View full size');
}

export async function editStory(page: Page) {
    await page.goto(`/stories/${STORY.id}?mode=edit`);
    await expect(page.locator('[contenteditable="true"]')).toContainText('Line 0');
}

export const openSettings = async (page: Page) => {
    await page.goto('/settings');
    await expect(page.getByRole('article')).toBeVisible();
};

/** Every dialog, how to open it, and what it is on phones. */
export const DIALOGS: Array<{ name: string; kind: 'full' | 'fit'; open: (page: Page) => Promise<void> }> = [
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
            // It opens once the server has answered
            await expect(page.getByRole('dialog', { name: 'Someone else changed this story' })).toBeVisible();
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
export async function openDiscard(page: Page) {
    await button(page, 'Discard').click();
    await expect(page.getByRole('dialog', { name: 'Discard changes?' })).toBeVisible();
}

/** Opens the map and waits until its page responds. Without a graphics card the browser draws the
 *  map itself, which keeps the page busy for seconds on a loaded machine, longer than a normal wait. */
export async function gotoMap(page: Page, query = '') {
    await page.goto(`/map${query}`);
    await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(async () => {
        const end = performance.now() + 20_000;
        for (let quick = 0; quick < 10 && performance.now() < end;) {
            const start = performance.now();
            await new Promise(requestAnimationFrame);
            quick = performance.now() - start < 100 ? quick + 1 : 0;
        }
    });
}
