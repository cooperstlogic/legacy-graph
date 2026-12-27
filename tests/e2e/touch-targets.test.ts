import { test, expect, type Locator, type Page } from '@playwright/test';
import {
    DIALOGS, OTHER_PHOTO, PERSON_ID, PHONE, PHONE_TURNED, STORY,
    button, dialog, editStory, fakePages, gotoMap, gotoPerson, openEvent, openPersonLightbox, openSettings, openTile, still, topBar,
    type Size,
} from './fakePages';

// The size of every control on a touch screen (SPECIFICATION.md §6.2.2 Touch rules): not a list
// of known controls but a sweep over every page, dialog, menu, list and editor, measuring where a
// tap reaches each control. API responses are faked, so the content is the same on every run.

const TABLET = { width: 820, height: 1180 };
const WIDE_TOUCH = { width: 1440, height: 900 };
const SIZES: Size[] = [PHONE, PHONE_TURNED, TABLET, WIDE_TOUCH];

// ── Measuring ─────────────────────────────────────────────────────────────

/** What is in front: a dialog, sheet, popover or menu, or the page. */
const inFront = async (page: Page) => {
    const front = page.locator('[role=dialog], [role=alertdialog], [role=menu]').filter({ visible: true });
    return await front.count() ? front.last() : page.locator('body');
};

/**
 * The controls in `scope` that a tap reaches on less than 44 × 44 px. From each control's middle
 * it walks out in all four directions for as long as a tap there reaches the control (or its
 * label), so a control that is covered, cut off or overlapped by another counts as small.
 */
async function smallTargets(scope: Locator): Promise<string[]> {
    return scope.evaluate(async (root) => {
        const NEEDED = 44;
        const CONTROLS = 'button, a[href], input, select, textarea, summary, [role=button], [role=tab], [role=option], [role=menuitem], [role=switch], [role=slider], [role=checkbox], [role=radio], [role=combobox], .milkdown-slash-menu li, .milkdown-icon.button, .milkdown-image-block .operation-item, .milkdown-image-block .uploader, .milkdown-image-block .confirm, .label-wrapper:has(.checked, .unchecked)';
        // SPECIFICATION.md §6.2.2: what is drawn in a chart, and the map library's attribution
        const EXEMPT = 'svg *, .maplibregl-ctrl-attrib *, .reactEasyCrop_Container *';
        /** A link inside running text. */
        const inText = (e: Element) => e.matches('a') && getComputedStyle(e).display === 'inline'
            && e.parentElement!.textContent!.trim().length > e.textContent!.trim().length;
        const usable = (e: HTMLElement) => {
            if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: false }) || e.closest('[inert], .sr-only')) return false;
            const b = e.getBoundingClientRect();
            if (b.width < 2 || b.height < 2) return false;
            return !(e as HTMLButtonElement).disabled && !e.matches('[data-disabled], [data-disabled=true]') && getComputedStyle(e).pointerEvents !== 'none';
        };
        const small: string[] = [];
        for (const e of root.querySelectorAll<HTMLElement>(CONTROLS)) {
            if (e.matches(EXEMPT) || !usable(e) || inText(e)) continue;
            e.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const b = e.getBoundingClientRect();
            const reaches = (x: number, y: number) => {
                const hit = document.elementFromPoint(x, y);
                if (!hit) return false;
                if (e.contains(hit) || hit.closest('[data-tap-area]')?.contains(e)) return true;
                // A label's own controls take their taps themselves
                // The editor's own placeholder over a photo's link field, which gives it the focus
                if (hit.closest('.link-importer .placeholder')?.parentElement?.contains(e)) return true;
                const label = hit.closest('label');
                return !!label && label.control === e && !hit.closest('button, a');
            };
            const [x, y] = [b.left + b.width / 2, b.top + b.height / 2];
            const walk = (dx: number, dy: number) => { let n = 0; while (n < 60 && reaches(x + dx * (n + 1), y + dy * (n + 1))) n++; return n; };
            const middle = reaches(x, y);
            const width = middle ? walk(-1, 0) + walk(1, 0) + 1 : 0;
            const height = middle ? walk(0, -1) + walk(0, 1) + 1 : 0;
            // (a pixel for boxes that don't start on one)
            if (width >= NEEDED - 1 && height >= NEEDED - 1) continue;
            const name = (e.getAttribute('aria-label') || e.getAttribute('title') || e.textContent || (e as HTMLInputElement).placeholder || e.id || e.outerHTML.slice(0, 80)).trim().slice(0, 40);
            const cover = middle ? '' : ` under ${document.elementFromPoint(x, y)?.outerHTML.slice(0, 80)}`;
            small.push(`${e.getAttribute('role') ?? e.tagName.toLowerCase()} "${name}" ${width}×${height}${cover}`);
        }
        return [...new Set(small)];
    });
}

async function expectTargets(page: Page, scope?: Locator) {
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await still(page);
    expect(await smallTargets(scope ?? await inFront(page))).toEqual([]);
}

// ── Everything there is to tap ────────────────────────────────────────────

/** The list under a field, which covers what is below it. */
const openList = (page: Page) => page.locator('[data-dropdown]');
const lightbox = (page: Page) => page.getByTestId('lightbox-details').locator('..');
const openGraph = async (page: Page, mode: string) => {
    await page.addInitScript(({ mode, focal }) => {
        localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode: mode, legendOpen: true }));
        localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: focal }, version: 1 }));
    }, { mode, focal: PERSON_ID });
    await page.goto('/');
    await expect(page.getByPlaceholder('Focal person…')).toHaveValue('Ottilie Dialogue');
};
const openMap = async (page: Page, query = '') => {
    await gotoMap(page, query);
    await expect(page.getByRole('slider', { name: 'Window start year' })).toBeVisible();
};
const openStory = async (page: Page) => {
    await page.goto(`/stories/${STORY.id}`);
    await expect(page.getByText('Line 0')).toBeVisible();
};
const openAssets = async (page: Page) => { await page.goto('/assets'); await expect(page.locator('img[src^="/assets/"]').first()).toBeVisible(); };
const openPeople = async (page: Page) => { await page.goto('/people'); await expect(page.getByRole('link', { name: 'Listed Person1', exact: true })).toBeVisible(); };

/** The pages and the states of them that show other controls. `at` limits a state to some sizes. */
const STATES: Array<{ name: string; open: (page: Page) => Promise<void>; scope?: (page: Page) => Locator; at?: Size[] }> = [
    { name: 'Graph (force)', open: page => openGraph(page, 'force') },
    { name: 'Graph (fan chart)', open: page => openGraph(page, 'fan') },
    { name: 'Graph (pedigree)', open: page => openGraph(page, 'pedigree') },
    {
        name: 'Graph: focal person list', scope: page => page.getByTestId('focal-person-list'), open: async (page) => {
            await openGraph(page, 'fan');
            await page.getByPlaceholder('Focal person…').click();
            await expect(page.getByRole('button', { name: /Person Number1\b/ })).toBeVisible();
        },
    },
    {
        name: 'Graph: Find person results', scope: page => page.getByTestId('find-person-results'), open: async (page) => {
            await openGraph(page, 'force');
            await page.getByPlaceholder('Find person…').fill('Number');
            await expect(page.getByTestId('find-person-results')).toBeVisible();
        },
    },
    {
        name: 'Graph: a preview', scope: page => page.getByTestId(/^person-preview-/), open: async (page) => {
            await openGraph(page, 'fan');
            await page.getByTestId('fan-chart-svg').locator('[data-arc-id="1:0"]').click();
            await expect(page.getByTestId(/^person-preview-/)).toBeVisible();
        },
    },
    { name: 'Map', open: page => openMap(page) },
    { name: 'Map: event types', open: async (page) => { await openMap(page); await button(page, 'Event type filter').click(); await expect(page.getByRole('checkbox', { name: 'birth' })).toBeVisible(); } },
    { name: 'Map: an event', scope: page => page.getByRole('complementary').filter({ hasText: 'Millbrook' }), open: async (page) => { await openMap(page, '?event=event-3'); await expect(button(page, 'Close')).toBeVisible(); } },
    { name: 'People', open: openPeople },
    { name: 'Person: Profile', open: page => gotoPerson(page, 'Profile') },
    { name: 'Person: Timeline', open: page => gotoPerson(page, 'Timeline') },
    { name: 'Person: Media', open: page => gotoPerson(page, 'Media') },
    { name: 'Person: Notebook', open: page => gotoPerson(page, 'Notebook') },
    { name: 'Person: Notebook, editing', open: async (page) => { await gotoPerson(page, 'Notebook'); await page.getByRole('button', { name: /^Edit$|Add notes|Edit notebook/i }).first().click(); await expect(page.locator('[contenteditable=true]')).toBeVisible(); } },
    { name: 'Person: History', open: async (page) => { await gotoPerson(page, 'More'); await page.getByRole('tab', { name: 'History' }).click(); await expect(page.getByRole('list', { name: 'Person history' })).toBeVisible(); } },
    { name: 'Person: name being edited', open: async (page) => { await gotoPerson(page, 'Profile'); await page.getByTitle('Click to edit name').click(); await expect(page.getByPlaceholder('First name')).toBeVisible(); } },
    { name: 'Person: sex being edited', open: async (page) => { await gotoPerson(page, 'Profile'); await page.getByTitle('Click to edit sex').click(); await expect(button(page, 'Male')).toBeVisible(); } },
    { name: 'Person: tag being added', open: async (page) => { await gotoPerson(page, 'Profile'); await button(page, 'Add').click(); await expect(page.getByPlaceholder('tag')).toBeVisible(); } },
    { name: 'Stories', open: async (page) => { await page.goto('/stories'); await expect(page.getByText('The mill story, part 0')).toBeVisible(); } },
    { name: 'Story reader', open: openStory },
    { name: 'Story editor', open: editStory },
    {
        name: 'Story editor: @mention list', scope: page => page.locator('body > *').filter({ has: page.getByRole('button', { name: /Found Person0/ }) }).last(), open: async (page) => {
            await editStory(page);
            await page.getByText('Line 0 of the notes').click();
            await page.keyboard.type(' @Found');
            await expect(page.getByRole('button', { name: /Found Person0/ })).toBeVisible();
        },
    },
    {
        name: 'Story editor: formatting toolbar', scope: page => page.locator('.milkdown-toolbar'), open: async (page) => {
            await editStory(page);
            await page.getByText('Line 2 of the notes').dblclick({ position: { x: 10, y: 12 } });
            await expect(page.locator('.milkdown-toolbar[data-show="true"]')).toBeVisible();
        },
    },
    {
        name: 'Story editor: "/" menu', scope: page => page.locator('.milkdown-slash-menu'), open: async (page) => {
            await editStory(page);
            await page.getByText('Line 6 of the notes').click();
            await page.waitForTimeout(100); // ProseMirror puts its own cursor back 20 ms after the focus
            // An empty paragraph between two halves of this one
            for (const key of ['Enter', 'Enter', 'ArrowUp']) await page.keyboard.press(key);
            await page.keyboard.type('/', { delay: 50 });
            await expect(page.locator('.milkdown-slash-menu[data-show="true"]')).toBeVisible();
        },
    },
    {
        name: 'Story editor: a photo, an empty one and a task list', scope: page => page.locator('[contenteditable=true]'), open: async (page) => {
            const story = { ...STORY, content: `Line 0 of the notes.\n\n![1.00](/assets/${OTHER_PHOTO} "The mill")\n\n![1.00]()\n\n- [ ] Ask the miller\n- [x] Read the ledger\n- [ ] Visit the river\n` };
            await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.fulfill({ json: story }));
            await editStory(page);
            await expect(page.locator('.label-wrapper .checked, .label-wrapper .unchecked')).toHaveCount(3);
            // Shown, not only there
            await expect.poll(() => page.locator('.milkdown-image-block .operation').first().evaluate(e => getComputedStyle(e).opacity)).toBe('1');
        },
    },
    ...(['shown', 'edited'] as const).map(what => ({
        name: `Story editor: a link ${what}`, scope: (page: Page) => page.locator(what === 'shown' ? '.milkdown-link-preview' : '.milkdown-link-edit'), open: async (page: Page) => {
            const story = { ...STORY, content: 'Line 0: read [the ledger](https://example.org/ledger) of the mill.' };
            await page.route(url => url.pathname === `/api/stories/${STORY.id}`, route => route.fulfill({ json: story }));
            await editStory(page);
            await page.locator('[contenteditable=true] a').click();
            await expect(page.locator('.milkdown-link-preview[data-show="true"]')).toBeVisible();
            if (what === 'shown') return;
            await page.locator('.link-edit-button').click();
            const field = page.getByPlaceholder('Paste link...');
            await expect(field).toBeVisible();
            await field.fill('https://example.org/other');
            await expect(page.locator('.milkdown-link-edit .button').first()).toBeVisible();
        },
    })),
    {
        name: 'Login', open: async (page) => {
            await page.route(url => url.pathname === '/api/auth/session', route => route.fulfill({ json: { authEnabled: true, username: null, role: null, guestAccess: false, sessionExpired: false } }));
            await page.goto('/');
            await expect(page.getByRole('button', { name: /Sign in/ })).toBeVisible();
        },
    },
    { name: 'Assets', open: openAssets },
    { name: 'Assets: people in the search', open: async (page) => { await openAssets(page); await page.getByPlaceholder('Search or @mention…').fill('@Found'); await page.getByRole('button', { name: /Found Person0/ }).click(); await expect(page.getByRole('button', { name: /^Remove Found/ })).toBeVisible(); } },
    { name: 'Assets: people to pick in the search', scope: openList, open: async (page) => { await openAssets(page); await page.getByPlaceholder('Search or @mention…').fill('@Found'); await expect(page.getByRole('button', { name: /Found Person0/ })).toBeVisible(); } },
    { name: 'Search', open: async (page) => { await page.goto('/search?q=Found'); await expect(page.getByText('Found Person0', { exact: false }).first()).toBeVisible(); } },
    { name: 'Settings', open: openSettings },
    { name: 'Settings: a commit', open: async (page) => { await openSettings(page); await page.getByRole('button', { name: /abc1234.*A commit/ }).click(); await expect(page.getByRole('button', { name: /Restore to this commit/ })).toBeVisible(); } },
    { name: 'Not found', open: async (page) => { await page.goto('/nowhere'); await expect(page.getByRole('heading', { level: 1 })).toBeVisible(); } },
    { name: 'Command Palette', open: async (page) => { await openPeople(page); await topBar(page).getByRole('button', { name: /Search/ }).click(); await expect(page.getByRole('option').first()).toBeVisible(); } },
    { name: 'Command Palette: results', open: async (page) => { await openPeople(page); await topBar(page).getByRole('button', { name: /Search/ }).click(); await page.getByPlaceholder('Search people, stories, places...').fill('Found'); await expect(page.getByRole('option', { name: /Found Person0/ })).toBeVisible(); } },
    { name: 'Navigation drawer', at: [PHONE], open: async (page) => { await openPeople(page); await button(page, 'Open navigation').click(); await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible(); } },
    { name: 'Story reader: "⋯" menu', at: [PHONE], open: async (page) => { await openStory(page); await button(page, 'More actions').click(); await expect(page.getByRole('menuitem').first()).toBeVisible(); } },
    { name: 'Lightbox (gallery)', scope: lightbox, open: async (page) => { await openAssets(page); await openTile(page, OTHER_PHOTO, 'View details'); } },
    { name: 'Lightbox (person)', scope: lightbox, open: openPersonLightbox },
    ...(['Name', 'Date', 'Location', 'Description'] as const).map((field, i) => ({
        name: `Lightbox: ${field} being edited`, scope: lightbox, open: async (page: Page) => {
            await openPersonLightbox(page);
            await page.getByTestId('lightbox-details').getByText(field, { exact: true }).locator('..').getByRole('button').first().click();
            await expect(page.getByTestId('lightbox-details').getByRole(i === 2 ? 'combobox' : 'textbox').or(page.getByTestId('lightbox-details').locator('input, textarea')).first()).toBeVisible();
        },
    })),
    ...(['Parents', 'Spouses', 'Siblings'] as const).map(tab => ({
        name: `Manage Relationships: ${tab}`, open: async (page: Page) => {
            await gotoPerson(page, 'Profile');
            await button(page, 'Manage Relationships').click();
            await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
        },
    })),
    {
        name: 'Manage Relationships: search results', scope: openList, open: async (page) => {
            await gotoPerson(page, 'Profile');
            await button(page, 'Manage Relationships').click();
            await dialog(page).getByPlaceholder(/search/i).first().fill('Found');
            await expect(dialog(page).getByText('Found Person0', { exact: false }).first()).toBeVisible();
        },
    },
    { name: 'Edit Event: place results', scope: openList, open: async (page) => { await openEvent(page); const place = dialog(page).getByPlaceholder('City, Country'); await place.fill('Millb'); await expect(dialog(page).getByText('Millbrook Falls')).toBeVisible(); } },
    ...DIALOGS.map(({ name, open }) => ({
        name: `Dialog: ${name}`, open: async (page: Page) => { await open(page); await expect(dialog(page)).toBeVisible(); },
    })),
];

test.describe('every control is at least 44 × 44 px where the pointer is coarse', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: PHONE });
    for (const { name, open, scope, at } of STATES) {
        test(name, async ({ page }) => {
            await fakePages(page);
            for (const size of at ?? SIZES) {
                await test.step(`${size.width}×${size.height}`, async () => {
                    await page.setViewportSize(size);
                    await open(page);
                    await expectTargets(page, scope?.(page));
                });
            }
        });
    }
});
