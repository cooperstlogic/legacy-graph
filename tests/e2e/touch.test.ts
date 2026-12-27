import { test, expect, type Browser, type CDPSession, type Locator, type Page } from '@playwright/test';
import {
    ASSETS, MAIN, OTHER_PHOTO, PERSON_ID, PHONE, PHOTO, STORY,
    button, dialog, editStory, fakePages, gotoMap, gotoPerson, openEvent, openTile, still,
    type Role, type Size,
} from './fakePages';

// What a screen that can be touched shows and does (SPECIFICATION.md §6.2.2 Touch rules and
// §6.3.2): nothing appears only on hover, cards have a "⋯" menu, and one tap is one action.
// touch-targets.test.ts measures the sizes. API responses are faked.

const TABLET = { width: 820, height: 1180 };
const DESKTOP = { width: 1440, height: 900 };

// ── Pointers ──────────────────────────────────────────────────────────────

/** Chromium's pointer (1 none, 2 coarse, 4 fine) and hover (1 none, 2 hover) flags. */
const pointers = (primary: number, available: number) =>
    [`--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=${primary},availablePointerTypes=${available}`];
const DEVICES = {
    'a mouse': { touch: false, coarse: false, args: [] },
    'a laptop with a touch screen': { touch: true, coarse: false, args: pointers(4, 6) },
    'a tablet with a mouse': { touch: true, coarse: true, args: pointers(2, 6) },
    'a phone or tablet': { touch: true, coarse: true, args: null },
} as const;
type Device = keyof typeof DEVICES;

/** Runs `use` on a page of a browser with this device's pointers. */
async function onDevice(browser: Browser, baseURL: string | undefined, name: Device, viewport: Size, use: (page: Page) => Promise<void>) {
    const { args, touch, coarse } = DEVICES[name];
    const own = args?.length ? await browser.browserType().launch({ args: [...args] }) : null;
    const context = await (own ?? browser).newContext({ baseURL, viewport, ...(args ? {} : { hasTouch: true, isMobile: true }) });
    try {
        const page = await context.newPage();
        const is = (query: string) => page.evaluate(q => matchMedia(q).matches, query);
        expect([await is('(hover: none), (any-pointer: coarse)'), await is('(pointer: coarse)')], 'the emulation').toEqual([touch, coarse]);
        await use(page);
    } finally {
        await context.close();
        await own?.close();
    }
}

/** Shown, and not see-through. */
const seen = (locator: Locator) => locator.evaluateAll(all => all.some(e => e.checkVisibility({ opacityProperty: true, visibilityProperty: true })));
const expectSeen = (locator: Locator, yes: boolean, what: string) => expect.poll(() => seen(locator), what).toBe(yes);

/** Focuses it as the Tab key does: focus after a click doesn't count as the keyboard's. */
async function tabTo(page: Page, control: Locator) {
    await control.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(control).toBeFocused();
}

const tile = (page: Page, filename: string) => page.locator('.group', { has: page.locator(`img[src="/assets/${filename}"]`) }).first();
const menuItems = (page: Page) => page.getByRole('menuitem').allTextContents();

// ── What is visible ───────────────────────────────────────────────────────

for (const device of Object.keys(DEVICES) as Device[]) {
    const { touch } = DEVICES[device];
    test(`${device}: what a mouse reveals by hovering is ${touch ? 'always visible' : 'hidden until then, or until it has the focus'}`, async ({ browser, baseURL }) => {
        await onDevice(browser, baseURL, device, DESKTOP, async (page) => {
            await fakePages(page);
            await page.route(url => url.pathname === `/api/people/${PERSON_ID}`, route => route.fulfill({ json: { ...MAIN, tags: ['miller'] } }));

            await gotoPerson(page);
            await page.mouse.move(700, 5);
            const removeTag = button(page, 'Remove tag miller');
            const pencil = page.getByTitle('Click to edit name').locator('svg');
            const chevron = page.getByRole('button', { name: /Occupation/ }).locator('svg').last();
            for (const [what, control] of [['tag', removeTag], ['pencil', pencil], ['chevron', chevron]] as const) await expectSeen(control, touch, what);
            if (!touch) {
                await page.getByTitle('Click to edit name').hover();
                await expectSeen(pencil, true, 'pencil under the mouse');
                await page.mouse.move(700, 5);
                await expectSeen(pencil, false, 'pencil after the mouse left');
                // The keyboard gets to see it too
                await tabTo(page, page.getByTitle('Click to edit name'));
                await expectSeen(pencil, true, 'pencil of the focused name');
                await tabTo(page, removeTag);
                await expectSeen(removeTag, true, 'focused tag button');
            }

            await button(page, 'Manage Relationships').click();
            await page.mouse.move(5, 5);
            await expectSeen(button(dialog(page), 'Remove parent').first(), touch, 'relationship');
            await page.keyboard.press('Escape');

            await openEvent(page);
            await page.mouse.move(5, 5);
            await expectSeen(button(dialog(page), 'Remove photo from event'), touch, "event's photo");
            if (!touch) {
                await tabTo(page, button(dialog(page), 'Remove photo from event'));
                await expectSeen(button(dialog(page), 'Remove photo from event'), true, "event's photo, focused");
            }
        });
    });

    test(`${device}: photo and story cards ${touch ? 'have a menu, and no buttons over the photo' : 'have buttons over the photo, and no menu'}`, async ({ browser, baseURL }) => {
        await onDevice(browser, baseURL, device, DESKTOP, async (page) => {
            await fakePages(page);
            const menus = page.getByRole('button', { name: /^Actions for / });
            for (const [path, action] of [['/assets', 'Delete asset'], ['/stories', 'Delete story'], [`/people/${PERSON_ID}`, 'Remove from profile'], [`/stories/${STORY.id}?mode=edit`, 'Remove photo']] as const) {
                await page.goto(path);
                await expect(page.locator(`img[src="/assets/${PHOTO}"]`).first()).toBeAttached();
                await page.mouse.move(700, 5);
                if (touch) {
                    await expect(menus.first(), path).toBeVisible();
                    await expect(page.getByRole('button', { name: action }), `${path}: ${action}`).toHaveCount(0);
                } else {
                    await expect(menus, path).toHaveCount(0);
                    const control = page.getByRole('button', { name: action }).first();
                    await expectSeen(control, false, `${path}: ${action}`);
                    await tabTo(page, control);
                    await expectSeen(control, true, `${path}: ${action}, focused`);
                }
            }
        });
    });
}

// ── Touch ─────────────────────────────────────────────────────────────────

test.describe('Touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

    const CARDS: Array<{ name: string; open: (page: Page) => Promise<unknown>; menus: Record<Role, string[] | null>; subject: string }> = [
        { name: 'gallery', open: page => page.goto('/assets'), subject: PHOTO, menus: { admin: ['Delete asset'], editor: null, viewer: null, guest: null } },
        { name: "person's photos", open: page => gotoPerson(page, 'Media'), subject: OTHER_PHOTO, menus: { admin: ['Set as primary photo', 'Remove from profile'], editor: ['Set as primary photo', 'Remove from profile'], viewer: null, guest: null } },
        { name: 'stories', open: page => page.goto('/stories'), subject: 'The mill story, part 0', menus: { admin: ['Delete story'], editor: ['Delete story'], viewer: null, guest: null } },
    ];
    for (const { name, open, menus, subject } of CARDS) {
        for (const role of ['admin', 'editor', 'viewer', 'guest'] as const) {
            test(`${name}: the card's menu for ${role}`, async ({ page }) => {
                await fakePages(page, role);
                await open(page);
                await expect(page.locator(`img[src="/assets/${PHOTO}"]`).first()).toBeVisible();
                const menu = page.getByRole('button', { name: `Actions for ${subject}` });
                if (!menus[role]) {
                    await expect(page.getByRole('button', { name: /^Actions for / })).toHaveCount(0);
                    return;
                }
                const url = page.url();
                await menu.tap();
                expect(await menuItems(page)).toEqual(menus[role]);
                // The menu's tap is not one on the card, nor is choosing from it
                await page.getByRole('menuitem').last().tap();
                await expect(dialog(page)).toBeVisible();
                expect(page.url()).toBe(url);
                await expect(page.getByTestId('lightbox-details')).toHaveCount(0);
                // Nothing was done yet: it asks first, and the focus goes back to the menu's button
                await button(dialog(page), 'Cancel').tap();
                await expect(dialog(page)).toHaveCount(0);
                await expect(menu).toBeFocused();
            });
        }
    }

    for (const { name, open, subject } of CARDS) {
        test(`${name}: a tap outside the open menu only closes it`, async ({ page }) => {
            await fakePages(page);
            await open(page);
            const menu = button(page, `Actions for ${subject}`);
            for (const ms of [0, 80, 250]) {
                await menu.tap();
                await expect(page.getByRole('menu')).toBeVisible();
                const url = page.url();
                await press(page, page.locator(`img[src="/assets/${PHOTO}"]`).first(), ms);
                await expect(page.getByRole('menu')).toHaveCount(0);
                await page.waitForTimeout(300);
                expect(page.url(), `${ms} ms`).toBe(url);
                await expect(page.getByTestId('lightbox-details')).toHaveCount(0);
            }
            // The next tap counts again, also right after a menu was closed
            await menu.tap();
            await press(page, page.locator(`img[src="/assets/${PHOTO}"]`).first(), 0);
            await expect(page.getByRole('menu')).toHaveCount(0);
            await menu.tap();
            await expect(page.getByRole('menu')).toBeVisible();
        });
    }

    for (const role of ['admin', 'viewer', 'guest'] as const) {
        test(`pencils and chevrons for ${role}: only where there is something to edit`, async ({ page }) => {
            await fakePages(page, role);
            const pencils = page.locator('.lucide-pencil').filter({ visible: true });
            await gotoPerson(page, 'Profile');
            await expect(page.getByTitle('Click to edit name')).toBeVisible();
            await (role === 'admin' ? expect(pencils.first()).toBeVisible() : expect(pencils).toHaveCount(0));
            await gotoPerson(page, 'Timeline');
            const event = page.getByRole('button', { name: /Occupation/ });
            await expect(event).toBeVisible();
            await expect(event.locator('.lucide-chevron-right')).toHaveCount(role === 'admin' ? 1 : 0);
            await gotoPerson(page, 'Media');
            await openTile(page, OTHER_PHOTO, 'View full size');
            await expect(page.getByTestId('lightbox-details')).toBeVisible();
            await expect(page.getByTestId('lightbox-details').locator('.lucide-pencil')).toHaveCount(role === 'admin' ? 3 : 0);
        });
    }

    test('a phone turned sideways: the navigation shows every page, and the open one', async ({ page }) => {
        await fakePages(page);
        const nav = page.getByRole('navigation', { name: 'Main' });
        const inView = (name: string) => nav.getByRole('link', { name }).evaluate((e) => {
            const b = e.getBoundingClientRect(), list = e.parentElement!.getBoundingClientRect();
            return b.top >= list.top - 1 && b.bottom <= list.bottom + 1;
        });
        await page.setViewportSize({ width: 844, height: 390 });
        await page.goto('/');
        for (const name of ['Graph', 'Map', 'People', 'Stories', 'Assets']) await expect.poll(() => inView(name), name).toBe(true);
        // Shorter still, under a browser's bars: the open page's item is scrolled to
        await page.setViewportSize({ width: 844, height: 290 });
        await page.goto('/assets');
        await expect.poll(() => inView('Assets')).toBe(true);
        await nav.getByRole('link', { name: 'Map' }).tap();
        await expect(page).toHaveURL(/\/map/);
        await expect.poll(() => inView('Map')).toBe(true);
    });

    test("a date that can't be read: the field says so, and Save goes to it", async ({ page }) => {
        await fakePages(page);
        const saved: Array<{ events?: Array<Record<string, unknown>> }> = [];
        await page.route(url => url.pathname === `/api/people/${PERSON_ID}`, (route) => {
            if (route.request().method() === 'PUT') saved.push(route.request().postDataJSON());
            return route.fulfill({ json: MAIN });
        });
        const says = page.getByText("This date can't be read", { exact: false });
        // Sideways, where there is little room and a message at the bottom covered the button
        for (const size of [PHONE, { width: 844, height: 390 }]) {
            await page.setViewportSize(size);
            await openEvent(page);
            await expect(says).toHaveCount(0);
            const range = dialog(page).getByLabel('Date range');
            await range.setChecked(true);
            const start = dialog(page).getByPlaceholder('e.g. 15 Jun 1920 or 1920 or abt 1920');
            const end = dialog(page).getByPlaceholder('e.g. 1925 or 15 Jun 1925');
            await start.fill('1920');
            await end.fill('1925');
            for (const field of [start, end]) {
                await field.fill('sometime 19');
                await expect(says).toHaveCount(1);
                await page.getByPlaceholder('Notes', { exact: false }).or(dialog(page).locator('textarea')).last().focus();
                await still(page);
                await button(dialog(page), 'Update').tap({ force: true });
                await expect(field).toBeFocused();
                await expect(field).toBeInViewport();
                await expect(field).toHaveAccessibleDescription(/can't be read/);
                expect(saved).toEqual([]);
                await field.fill('1925');
                await expect(says).toHaveCount(0);
            }
            // At once: nothing lies over it
            await button(dialog(page), 'Update').tap({ timeout: 1000 });
            await expect.poll(() => saved.length).toBe(1);
            await expect(dialog(page)).toHaveCount(0);
            saved.length = 0;
        }
        await page.goto('/assets');
        await openTile(page, PHOTO, 'View details');
        const details = page.getByTestId('lightbox-details');
        await details.getByRole('button').filter({ has: page.locator('.lucide-pencil') }).nth(1).tap();
        const date = page.getByPlaceholder('e.g. Jun 1950');
        await date.fill('sometime 19');
        await expect(says).toBeVisible();
        await button(details, 'Save').tap({ force: true });
        await expect(date).toBeFocused();
    });

    test("uploading files with a date that can't be read: stopped at the date, and nothing sent", async ({ page }) => {
        await fakePages(page);
        let uploads = 0;
        await page.route(url => /^\/api\/(assets|gallery)/.test(url.pathname), (route) => {
            if (route.request().method() === 'GET') return route.fallback();
            uploads++;
            return route.fulfill({ json: { uploaded: [{ filename: 'new.png' }], rejected: [] } });
        });
        await page.goto('/assets');
        await button(page, 'Upload').tap();
        await dialog(page).locator('input[type=file]').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: Buffer.from('x') });
        const date = dialog(page).getByPlaceholder('e.g. Jun 1950');
        const upload = dialog(page).getByRole('button', { name: /^Upload \(/ });
        await date.fill('sometime 19');
        await expect(date).toHaveAccessibleDescription(/can't be read/);
        await still(page);
        await upload.tap({ force: true });
        await expect(date).toBeFocused();
        expect(uploads).toBe(0);
        await date.fill('1920');
        await upload.tap();
        await expect.poll(() => uploads).toBeGreaterThan(0);
    });

    test('a tap that closes a menu switches no tab, and the next one does', async ({ page }) => {
        await fakePages(page);
        await gotoPerson(page, 'Media');
        // Not by role: the page is hidden from assistive technology while the menu is open
        const timeline = page.locator('[role=tab]', { hasText: 'Timeline' });
        for (const ms of [0, 60, 200]) {
            await button(page, `Actions for ${OTHER_PHOTO}`).tap();
            await expect(page.getByRole('menu')).toBeVisible();
            await press(page, timeline, ms, { scroll: false });
            await expect(page.getByRole('menu')).toHaveCount(0);
            await page.waitForTimeout(300);
            await expect(page.getByRole('tab', { name: 'Media' }), `${ms} ms`).toHaveAttribute('aria-selected', 'true');
        }
        await press(page, timeline, 0);
        await expect(timeline).toHaveAttribute('aria-selected', 'true');
    });

    test('a menu closed with a pen that makes no touches leaves the next tap alone', async ({ page }) => {
        await fakePages(page);
        await gotoPerson(page, 'Media');
        const timeline = page.locator('[role=tab]', { hasText: 'Timeline' });
        await button(page, `Actions for ${OTHER_PHOTO}`).tap();
        await expect(page.getByRole('menu')).toBeVisible();
        const cdp = await page.context().newCDPSession(page);
        const b = (await page.getByRole('heading', { level: 1 }).or(page.locator('h1')).first().boundingBox())!;
        for (const type of ['mousePressed', 'mouseReleased'] as const) {
            await cdp.send('Input.dispatchMouseEvent', { type, x: b.x + 5, y: b.y + 5, button: 'left', clickCount: 1, pointerType: 'pen' });
        }
        await expect(page.getByRole('menu')).toHaveCount(0);
        await press(page, timeline, 0);
        await expect(timeline).toHaveAttribute('aria-selected', 'true');
    });

    test("an event saved with dates that can't be read: other changes are saved, and the dates kept", async ({ page }) => {
        await fakePages(page);
        const events = (MAIN.events as Array<Record<string, unknown>>).map(e => ({ ...e, date: 'BET 1900 AND 1905', sort_date: '1900-01-01', end_date: 'BEF 12 JAN 1910', sort_end_date: '1910-01-12' }));
        const saved: Array<{ events: Array<Record<string, unknown>> }> = [];
        await page.route(url => url.pathname === `/api/people/${PERSON_ID}`, (route) => {
            if (route.request().method() === 'PUT') saved.push(route.request().postDataJSON());
            return route.fulfill({ json: { ...MAIN, events, timeline: [{ type: 'occupation', sort_date: '1900-01-01', data: events[0] }] } });
        });
        await openEvent(page);
        await expect(page.getByText("This date can't be read", { exact: false })).toHaveCount(0);
        await still(page);
        await button(dialog(page), 'Update').tap();
        await expect.poll(() => saved.length).toBe(1);
        expect(saved[0].events).toContainEqual(expect.objectContaining({ type: 'occupation', date: 'BET 1900 AND 1905', sort_date: '1900-01-01', end_date: 'BEF 12 JAN 1910', sort_end_date: '1910-01-12' }));
    });

    test("the map drawer's person is in line with the icon", async ({ page }) => {
        await fakePages(page);
        await gotoMap(page, '?event=event-3');
        const link = page.getByRole('link', { name: 'Person Number3' });
        await expect(link).toBeVisible();
        await still(page);
        const off = await link.evaluate((e) => {
            const range = document.createRange(); range.selectNodeContents(e);
            const mid = (b: DOMRect) => b.top + b.height / 2;
            return Math.abs(mid(range.getBoundingClientRect()) - mid(e.previousElementSibling!.getBoundingClientRect()));
        });
        expect(off).toBeLessThan(2);
    });

    test("the story editor's photos: set cover and remove from the menu", async ({ page }) => {
        await fakePages(page);
        let assets = STORY.metadata.assets;
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, (route) => {
            assets = route.request().postDataJSON()?.assets ?? assets;
            return route.fulfill({ json: { ...STORY, metadata: { ...STORY.metadata, assets } } });
        });
        await editStory(page);
        await button(page, 'Actions for photo 1').tap();
        expect(await menuItems(page)).toEqual(['Remove photo']);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toHaveCount(0);
        const first = page.getByTestId('page-body').locator('[data-scroll-x] img').first();
        await expect(first).toHaveAttribute('src', `/assets/${PHOTO}`);
        await button(page, 'Actions for photo 2').tap();
        await page.getByRole('menuitem', { name: 'Set cover' }).tap();
        await expect(first).toHaveAttribute('src', `/assets/${OTHER_PHOTO}`);
        await button(page, 'Actions for photo 1').tap();
        await page.getByRole('menuitem', { name: 'Remove photo' }).tap();
        await expect(page.getByRole('dialog', { name: 'Remove photo?' })).toBeVisible();
    });

    test('the menu covers no photo, badge or name', async ({ page }) => {
        await fakePages(page);
        for (const size of [PHONE, { width: 844, height: 390 }, TABLET]) {
            await page.setViewportSize(size);
            for (const open of [() => page.goto('/assets'), () => gotoPerson(page, 'Media'), () => page.goto('/stories'), () => editStory(page)]) {
                await open();
                await expect(page.getByRole('button', { name: /^Actions for / }).first()).toBeVisible();
                await still(page);
                const covered = await page.evaluate(() => {
                    const box = (e: Element) => e.getBoundingClientRect();
                    const icons = [...document.querySelectorAll('[aria-label^="Actions for "] svg')].filter(e => e.checkVisibility()).map(box);
                    const things = [...document.querySelectorAll('img, [data-slot=badge], h2, p')].filter(e => e.checkVisibility() && !e.closest('[role=menu]'));
                    return things.filter(e => icons.some(i => { const b = box(e); return i.left < b.right - 1 && i.right > b.left + 1 && i.top < b.bottom - 1 && i.bottom > b.top + 1; }))
                        .map(e => e.outerHTML.slice(0, 100));
                });
                expect(covered, `${page.url()} at ${size.width}`).toEqual([]);
            }
        }
    });

    test('a tap on a photo opens it, and nothing else', async ({ page }) => {
        await fakePages(page);
        await page.goto('/assets');
        const box = (await tile(page, PHOTO).boundingBox())!;
        await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.getByTestId('lightbox-details')).toBeVisible();
        await expect(dialog(page)).toHaveCount(0);
        await button(page, 'Close').tap();
        await gotoPerson(page, 'Media');
        await openTile(page, OTHER_PHOTO, 'View full size');
    });

    test('a person without a photo: the avatar offers the upload', async ({ page }) => {
        await fakePages(page);
        await page.route(url => url.pathname === `/api/people/${PERSON_ID}`, route => route.fulfill({ json: { ...MAIN, assets: [] } }));
        await gotoPerson(page, 'Profile');
        const chooser = page.waitForEvent('filechooser');
        await button(page, 'Upload a photo').tap();
        await chooser;
        await expectSeen(button(page, 'Upload a photo').locator('svg'), true, 'the upload icon');
    });

    /** Real touches, as `Locator.tap()` is one too short to notice what a longer one does. */
    async function press(page: Page, target: Locator, ms: number, { scroll = true } = {}) {
        const cdp: CDPSession = await page.context().newCDPSession(page);
        if (scroll) await target.scrollIntoViewIfNeeded();
        const b = (await target.boundingBox())!;
        const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await page.waitForTimeout(ms);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    /** Everything that was ever added to the page, by test id, class and role. */
    async function watchCards(page: Page) {
        await page.evaluate(() => {
            const w = window as unknown as { cards: string[] };
            w.cards = [];
            new MutationObserver(list => list.forEach(m => m.addedNodes.forEach((n) => {
                if (n instanceof HTMLElement && (n.matches('[data-slot=hover-card-content], .mention-hover-card') || n.querySelector('[data-slot=hover-card-content], .mention-hover-card'))) w.cards.push(n.outerHTML.slice(0, 80));
            }))).observe(document.body, { childList: true, subtree: true });
        });
        return () => page.evaluate(() => (window as unknown as { cards: string[] }).cards);
    }

    for (const ms of [30, 400]) {
        test(`a tap of ${ms} ms on a person chip in a card goes to the person, without the card a mouse gets`, async ({ page }) => {
            await fakePages(page);
            // The person takes a while to load, so that a card would have the time to open
            for (const path of ['/stories', '/assets']) {
                await page.goto(path);
                const chip = page.locator('[data-testid=page-body]').getByRole('link', { name: 'Relative Number0' }).first();
                await expect(chip).toBeVisible();
                const cards = await watchCards(page);
                await press(page, chip, ms);
                await expect(page).toHaveURL(/\/people\/N_dlg-rel-0$/);
                await page.waitForTimeout(900);
                expect(await cards()).toEqual([]);
                await expect(page).toHaveURL(/\/people\/N_dlg-rel-0$/);
            }
        });
    }

    test('a chip where the tap goes nowhere new opens no card either', async ({ page }) => {
        await fakePages(page);
        await gotoPerson(page, 'Profile');
        await button(page, 'Manage Relationships').tap();
        const chip = dialog(page).getByRole('link', { name: /Relative Number0/ }).first();
        await chip.evaluate(e => e.addEventListener('click', ev => ev.preventDefault(), { once: true, capture: true }));
        const cards = await watchCards(page);
        await press(page, chip, 30);
        await page.waitForTimeout(1200);
        expect(await cards()).toEqual([]);
    });

    test('a tap on an @mention goes to the person, without the card a mouse gets', async ({ page }) => {
        await fakePages(page);
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.fulfill({ json: { ...STORY, content: 'Line 0\n\nWith @N_dlg-rel-3 by the river.' } }));
        await page.goto(`/stories/${STORY.id}`);
        const mention = page.locator('[data-mention-id="N_dlg-rel-3"]');
        await expect(mention).toBeVisible();
        const cards = await watchCards(page);
        await press(page, mention, 30);
        await expect(page).toHaveURL(/\/people\/N_dlg-rel-3$/);
        expect(await cards()).toEqual([]);
    });

    test('a taller button keeps its icon beside its label, and a lone icon in the middle', async ({ page }) => {
        await fakePages(page);
        for (const open of [() => gotoPerson(page, 'Profile'), () => editStory(page), () => page.goto('/settings'), () => openEvent(page)]) {
            await open();
            await expect(page.locator('button:has(> svg)').first()).toBeVisible();
            await still(page);
            const off = await page.evaluate(() => [...document.querySelectorAll('button:has(> svg:only-child)')].filter(e => e.checkVisibility()).flatMap((e) => {
                const [b, icon] = [e, e.querySelector('svg')!].map(x => x.getBoundingClientRect());
                const text = document.createRange();
                text.selectNodeContents(e);
                const label = e.textContent!.trim();
                if (!label) return Math.abs(icon.left + icon.width / 2 - b.left - b.width / 2) > 2 ? [`${e.getAttribute('aria-label') ?? e.outerHTML.slice(0, 60)}: icon off the middle`] : [];
                const words = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
                while (words.nextNode()) if (words.currentNode.textContent!.trim()) { text.selectNodeContents(words.currentNode); break; }
                const t = text.getBoundingClientRect();
                return Math.max(t.left - icon.right, icon.left - t.right) > 16 ? [`${label}: icon ${Math.round(t.left - icon.right)} px away`] : [];
            }));
            expect(off, page.url()).toEqual([]);
        }
    });

    test('the map says why a scope that needs a focal person does nothing', async ({ page }) => {
        await fakePages(page);
        await gotoMap(page);
        await button(page, 'Focal lineage').tap({ force: true }); // it is aria-disabled
        await expect(page.locator('[data-sonner-toast]')).toContainText('Choose a focal person first');
    });

    test('information a mouse gets from a tooltip is on the page', async ({ page }) => {
        await fakePages(page);
        await gotoPerson(page, 'More');
        await page.getByRole('tab', { name: 'History' }).tap();
        const time = page.getByRole('list', { name: 'Person history' }).locator('time').first();
        await expect(time.locator('span')).toBeVisible();
        await expect(time).toContainText(/\(.*20(19|20)/); // the year in this machine's time zone
    });
});

// ── Mouse and keyboard ────────────────────────────────────────────────────

test('a mouse still gets the cards by hovering, and the keyboard by focusing', async ({ page }) => {
    await fakePages(page);
    await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.fulfill({ json: { ...STORY, content: 'Line 0\n\nWith @N_dlg-rel-3 by the river.' } }));
    await page.setViewportSize(DESKTOP);
    await page.goto(`/stories/${STORY.id}`);
    await page.locator('[data-mention-id="N_dlg-rel-3"]').hover();
    await expect(page.locator('.mention-hover-card')).toContainText('Relative Number3');
    await page.mouse.move(5, 5);
    await expect(page.locator('.mention-hover-card')).toHaveCount(0);

    await gotoPerson(page);
    const chip = page.getByRole('link', { name: /Relative Number0/ }).first();
    const card = page.locator('[data-slot=hover-card-content]');
    await chip.hover();
    await expect(card).toContainText('Relative Number0');
    await page.mouse.move(700, 5);
    await expect(card).toHaveCount(0);
    await chip.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(card).toContainText('Relative Number0');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/N_dlg-rel-0$/);
});

test('a key pressed in a control on a story card is not one on the card', async ({ page }) => {
    await fakePages(page);
    await page.goto('/stories');
    await button(page, 'Delete story').first().focus();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeVisible();
    await expect(page).toHaveURL(/\/stories$/);
});

test(`${ASSETS.length} photos: hovering a gallery card shows its actions, and moving on hides them`, async ({ page }) => {
    await fakePages(page);
    await page.setViewportSize(DESKTOP);
    await page.goto('/assets');
    const card = tile(page, PHOTO);
    await card.hover();
    await expectSeen(card.getByTitle('Delete asset'), true, 'under the mouse');
    await tile(page, OTHER_PHOTO).hover();
    await expectSeen(card.getByTitle('Delete asset'), false, 'after it left');
});
