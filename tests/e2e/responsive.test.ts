import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test';

// Responsive layout suite (SPECIFICATION.md §6.2.2, docs/responsive-plan.md step 1).
// Runs in three Playwright projects (playwright.config.ts): desktop (1920×1080, set below),
// tablet (820×1180) and mobile (390×844, isMobile, hasTouch).
//
// Every page must keep its controls on screen, and must not get stuck scrolled sideways
// when a control takes focus. Pages that don't pass yet are marked test.fixme with the plan
// step that fixes them; each step's PR removes its own fixme entries.

/** The plan's selector for interactive elements (docs/responsive-plan.md §2, "How to reproduce"). */
const INTERACTIVE = 'button, a, input, select, textarea, [role=tab], [role=button], [role=combobox], [role=switch]';

/** The width the wide-screen findings are about. Only this file runs at it; the rest of the
 *  desktop project keeps Playwright's default viewport. */
const WIDE = { width: 1920, height: 1080 };

type Width = 'desktop' | 'tablet' | 'mobile';

/** A 1×1 PNG, for the seeded photo. */
const PNG_BYTES = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

/** Content only this file creates and edits: seeded per project run, removed afterwards.
 *  (tests/fixtures/e2e-data is changed by other tests as the suite runs; the GEDCOM import
 *  test replaces every person in it.) */
interface Seed {
    personId: string;
    personName: string;
    /** A word that only the seeded person's name contains, for search. */
    token: string;
    storyId: string;
    storyTitle: string;
    /** Files of the story's photos, as the API named them. */
    storyPhotos: string[];
    photo: string;
}

const seed = {} as Seed;

function widthOf(testInfo: TestInfo): Width {
    const name = testInfo.project.name;
    if (name === 'mobile' || name === 'tablet') return name;
    return 'desktop';
}

/** Marks the test fixme at the widths that fail today, naming the plan step that fixes them. */
function fixmeAt(testInfo: TestInfo, fixme: Partial<Record<Width, string>> | undefined) {
    const step = fixme?.[widthOf(testInfo)];
    test.fixme(step !== undefined, `Fails at ${widthOf(testInfo)} until ${step}`);
}

/** Interactive elements whose box lies partly outside the viewport horizontally, ignoring
 *  anything inside [data-scroll-x] (chips in a row meant to scroll sideways). */
async function offscreenControls(page: Page): Promise<string[]> {
    const vw = page.viewportSize()!.width;
    return page.evaluate(({ selector, vw }) => {
        return [...document.querySelectorAll<HTMLElement>(selector)]
            .filter(e => !e.closest('[data-scroll-x]'))
            .filter(e => e.checkVisibility({ visibilityProperty: true }))
            .filter(e => {
                const b = e.getBoundingClientRect();
                return b.width > 0 && (b.right > vw + 1 || b.left < -1);
            })
            .map(e => (e.getAttribute('aria-label') || e.textContent || (e as HTMLInputElement).placeholder
                || e.getAttribute('title') || e.getAttribute('href') || e.tagName).trim().slice(0, 60));
    }, { selector: INTERACTIVE, vw });
}

interface FocusProblem {
    control: string;
    /** Elements left scrolled sideways (scrollLeft > 0) outside [data-scroll-x]. */
    scrolled: string[];
    /** overflow hidden/clip ancestors of the control whose content is wider than they are. */
    overflowing: string[];
}

/**
 * Focuses every interactive element with locator.focus() (not click(): click() scrolls the
 * element into view first, which is the bug, so it would hide it), and after each one checks
 * that nothing was scrolled sideways and that no overflow-hidden/clip ancestor of the control
 * has content wider than itself. Scroll positions are put back after each control, so each
 * is judged on its own. `within` limits it to a part of the page (a tab's panel, a drawer).
 */
async function focusProblems(page: Page, within: Locator = page.locator('body')): Promise<FocusProblem[]> {
    const count = await within.evaluate((root, selector) => {
        document.querySelectorAll('[data-responsive-probe]').forEach(e => e.removeAttribute('data-responsive-probe'));
        const els = [...root.querySelectorAll<HTMLElement>(selector)]
            .filter(e => e.checkVisibility({ visibilityProperty: true }));
        els.forEach((e, i) => e.setAttribute('data-responsive-probe', String(i)));
        return els.length;
    }, INTERACTIVE);

    const problems: FocusProblem[] = [];
    for (let i = 0; i < count; i++) {
        const control = page.locator(`[data-responsive-probe="${i}"]`);
        // Focusing a control can change the page (a tab activates on focus and swaps its
        // panel), so a control tagged earlier may be gone.
        if (await control.count() === 0) continue;
        await control.focus();
        const problem = await page.evaluate((i) => {
            const describe = (e: Element) => {
                const cls = typeof e.className === 'string' ? e.className : '';
                return `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${cls ? `.${cls.trim().split(/\s+/).slice(0, 6).join('.')}` : ''}`;
            };
            const el = document.querySelector(`[data-responsive-probe="${i}"]`);
            if (!el) return null;
            // A text field scrolling its own value (caret at the end of a long title) is
            // how text fields work, not the page scrolling sideways.
            const scrolledEls = [...document.querySelectorAll('*')]
                .filter(e => e.scrollLeft > 0 && !e.closest('[data-scroll-x]') && !e.matches('input, textarea'));
            const overflowing: string[] = [];
            for (let a = el.parentElement; a; a = a.parentElement) {
                const ox = getComputedStyle(a).overflowX;
                // An ellipsis box (`truncate`) reports its full text width as scrollWidth by
                // design: the text is cut on purpose, not pushed out of the layout.
                const ellipsis = getComputedStyle(a).textOverflow === 'ellipsis';
                if ((ox === 'hidden' || ox === 'clip') && !ellipsis && a.scrollWidth > a.clientWidth) {
                    overflowing.push(`${describe(a)} (${a.scrollWidth} > ${a.clientWidth})`);
                }
            }
            const scrolled = scrolledEls.map(e => `${describe(e)} (scrollLeft ${e.scrollLeft})`);
            // Put things back, so the next control is judged on its own
            scrolledEls.forEach(e => { e.scrollLeft = 0; });
            if (scrolled.length === 0 && overflowing.length === 0) return null;
            const control = (el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).placeholder
                || el.getAttribute('title') || el.getAttribute('href') || el.tagName).trim().slice(0, 60);
            return { control, scrolled, overflowing };
        }, i);
        if (problem) problems.push(problem);
    }
    return problems;
}

/**
 * Boxes that scroll sideways (overflow-x auto or scroll, content wider than the box) outside
 * [data-scroll-x]. The spec allows sideways scrolling only in containers marked for it, so an
 * overflow-auto list whose rows are wider than the screen is a failure even though nothing
 * is cut off. Text fields scrolling their own value are not counted.
 */
async function sidewaysScrollers(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        return [...document.querySelectorAll<HTMLElement>('body *')]
            .filter(e => !e.matches('input, textarea') && !e.closest('[data-scroll-x]'))
            .filter(e => {
                const ox = getComputedStyle(e).overflowX;
                return (ox === 'auto' || ox === 'scroll') && e.scrollWidth > e.clientWidth;
            })
            .filter(e => e.checkVisibility({ visibilityProperty: true }))
            .map(e => {
                const cls = typeof e.className === 'string' ? e.className : '';
                const name = `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${cls ? `.${cls.trim().split(/\s+/).slice(0, 6).join('.')}` : ''}`;
                return `${name} (${e.scrollWidth} > ${e.clientWidth})`;
            });
    });
}

/**
 * The layout checks every page gets. Soft assertions, so one run reports every kind of
 * failure on the page.
 */
async function checkLayout(page: Page, opts: { primary?: Locator } = {}) {
    // Web fonts change text widths when they swap in, so measure after they have loaded
    await page.evaluate(async () => { await document.fonts.ready; });

    expect.soft(await offscreenControls(page), 'interactive elements outside the viewport').toEqual([]);
    expect.soft(await sidewaysScrollers(page), 'boxes that scroll sideways outside [data-scroll-x]').toEqual([]);
    // The document itself, for pages with no clipping frame (the login page)
    expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), 'page wider than the viewport')
        .toBeLessThanOrEqual(page.viewportSize()!.width);

    // Judged before anything has had a chance to scroll the page
    if (opts.primary) await expect.soft(opts.primary, 'primary action fully on screen').toBeInViewport({ ratio: 1 });

    expect.soft(await focusProblems(page), 'focusing a control scrolls or overflows its container').toEqual([]);

    // Visible, enabled, and not covered by anything: a trial click runs the actionability
    // checks without clicking. The last focused control is blurred first, so a picker or
    // tooltip it opened on focus doesn't cover the action.
    if (opts.primary) {
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect.soft(opts.primary).toBeVisible();
        await opts.primary.click({ trial: true, timeout: 5_000 });
    }
}

/** A button or link by accessible name: some primary actions are links. */
function action(page: Page, name: string): Locator {
    return page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true }));
}

interface RouteCase {
    name: string;
    path: () => string;
    /** Dashboard chart mode, for the Graph page. */
    vizMode?: 'force' | 'fan' | 'pedigree';
    /** Resolves once the page shows the seeded content (never a timeout). */
    ready: (page: Page) => Promise<void>;
    primary?: (page: Page) => Locator;
    /** Widths that fail today, each with the last plan step the page needs before it passes
     *  (docs/responsive-plan.md §4). That step's PR removes the entry. */
    fixme?: Partial<Record<Width, string>>;
}

const focalPicker = (page: Page) => page.getByPlaceholder('Focal person…');

const STORY_PHOTO_COUNT = 6;
/** The seeded story's thumbnails in the filmstrip (each img's alt is its file name). */
const filmstripPhotos = (page: Page) =>
    page.locator(seed.storyPhotos.map(f => `img[alt="${f}"]`).join(', '));

const GRAPH_FIXME = { mobile: 'plan step 6 (Graph and Map toolbar)' };

const ROUTES: RouteCase[] = [
    {
        name: 'Graph (force)',
        fixme: GRAPH_FIXME,
        path: () => '/',
        vizMode: 'force',
        ready: page => expect(focalPicker(page)).toHaveValue(seed.personName),
    },
    {
        name: 'Graph (fan chart)',
        fixme: GRAPH_FIXME,
        path: () => '/',
        vizMode: 'fan',
        ready: async page => {
            await expect(focalPicker(page)).toHaveValue(seed.personName);
            await expect(page.getByTestId('fan-chart-svg')).toContainText('Marisol');
        },
    },
    {
        name: 'Graph (pedigree)',
        fixme: GRAPH_FIXME,
        path: () => '/',
        vizMode: 'pedigree',
        ready: async page => {
            await expect(focalPicker(page)).toHaveValue(seed.personName);
            await expect(page.getByTestId('pedigree-svg')).toContainText('Marisol');
        },
    },
    {
        name: 'Map',
        fixme: { mobile: 'plan step 6 (Graph and Map toolbar)' },
        path: () => `/map?scope=focal&person=${seed.personId}`,
        ready: async page => {
            await expect(focalPicker(page)).toHaveValue(seed.personName);
            // The time slider renders once the seeded (geocoded) events have loaded
            await expect(page.getByRole('button', { name: 'Play' })).toBeAttached();
        },
    },
    {
        name: 'People',
        fixme: { mobile: 'plan step 4 (people list rows)' },
        // Sorted by last edit, newest first: the seeded person is the first row
        path: () => '/people',
        ready: page => expect(page.getByText(seed.personName).first()).toBeAttached(),
        primary: page => action(page, 'New Person'),
    },
    {
        name: 'Person detail',
        path: () => `/people/${seed.personId}`,
        ready: async page => {
            await expect(page.getByRole('heading', { name: seed.personName })).toBeAttached();
            // In the Identity Panel, which shows at every width (the phone's first tab)
            await expect(page.getByText('b. 3 MAR 1901')).toBeVisible();
        },
        primary: page => action(page, 'Add Event'),
    },
    {
        name: 'Stories',
        // Sorted by story date, newest first: the seeded story (dated 2099) is first
        path: () => '/stories',
        ready: page => expect(page.getByText(seed.storyTitle).first()).toBeAttached(),
        primary: page => action(page, 'New Story'),
    },
    {
        name: 'Story reader',
        path: () => `/stories/${seed.storyId}`,
        ready: async page => {
            await expect(page.getByText(seed.storyTitle).first()).toBeAttached();
            await expect(filmstripPhotos(page)).toHaveCount(STORY_PHOTO_COUNT);
            await expect(page.getByRole('link', { name: seed.personName }).first()).toBeAttached();
        },
        primary: page => action(page, 'Edit Story'),
    },
    {
        name: 'Story editor',
        path: () => `/stories/${seed.storyId}?mode=edit`,
        ready: async page => {
            await expect(page.getByPlaceholder('Story title…')).toHaveValue(seed.storyTitle);
            await expect(filmstripPhotos(page)).toHaveCount(STORY_PHOTO_COUNT);
            await expect(page.getByRole('link', { name: seed.personName }).first()).toBeAttached();
        },
        primary: page => action(page, 'Save'),
    },
    {
        name: 'Assets',
        // Sorted by name: the seeded photo's name starts with "0", so it comes first
        path: () => '/assets',
        ready: page => expect(page.locator(`img[alt="${displayName(seed.photo)}"]`)).toBeAttached(),
        primary: page => action(page, 'Upload'),
    },
    {
        name: 'Search',
        path: () => `/search?q=${seed.token}`,
        ready: page => expect(page.getByText(seed.personName).first()).toBeAttached(),
    },
    {
        name: 'Settings',
        // Settings shows no seeded content; the heap gauge appears once the system status
        // has loaded, and no test changes it
        path: () => '/settings',
        ready: page => expect(page.getByRole('progressbar', { name: 'Heap usage' })).toBeAttached(),
    },
    {
        name: 'Import (redirects to Settings → Data)',
        path: () => '/import',
        ready: async page => {
            await expect(page).toHaveURL(/\/settings#data$/);
            await expect(page.getByRole('progressbar', { name: 'Heap usage' })).toBeAttached();
        },
    },
];

/** The gallery's display name for a file: extension dropped, - and _ as spaces. */
function displayName(filename: string): string {
    const dot = filename.lastIndexOf('.');
    return (dot > 0 ? filename.slice(0, dot) : filename).replace(/[_-]/g, ' ');
}

test.beforeEach(async ({ page }, testInfo) => {
    if (widthOf(testInfo) === 'desktop') await page.setViewportSize(WIDE);
});

test.describe('Responsive layout: app pages', () => {
    test.beforeAll(async ({ request }, testInfo) => {
        await expect.poll(async () => {
            const res = await request.get('/api/system/status');
            return res.ok() ? (await res.json()).hydrationState : res.status();
        }, { message: 'backend hydrated', timeout: 60_000 }).toBe('ready');

        // Invented names only (CLAUDE.md rule 8). Letters only, so search sees one word.
        const suffix = `${testInfo.project.name}${Date.now().toString(36)}`.replace(/[^a-z]/gi, '');
        seed.token = `Layoutcheck${suffix}`;
        seed.personName = `Marisol ${seed.token}`;

        const person = await request.post('/api/people', {
            data: {
                names: [{ first: 'Marisol', last: seed.token, primary: true }],
                sex: 'F',
                events: [{
                    id: `layoutcheck-birth-${suffix}`,
                    type: 'birth',
                    date: '3 MAR 1901',
                    sort_date: '1901-03-03',
                    location: { name: 'Springfield', lat: 39.8, lng: -89.6 },
                }],
            },
        });
        expect(person.ok(), await person.text()).toBeTruthy();
        seed.personId = (await person.json()).id;

        seed.photo = `0-layoutcheck-${suffix}.png`;
        const upload = await request.put(`/api/people/${seed.personId}/media`, {
            multipart: { file: { name: seed.photo, mimeType: 'image/png', buffer: PNG_BYTES } },
        });
        expect(upload.ok(), await upload.text()).toBeTruthy();

        seed.storyTitle = `Layoutcheck story ${suffix}`;
        const story = await request.post('/api/stories', {
            data: {
                title: seed.storyTitle,
                date: '2099',
                content: `A synthetic story about @${seed.personId} and the house on the hill.`,
            },
        });
        expect(story.ok(), await story.text()).toBeTruthy();
        seed.storyId = (await story.json()).id;

        // Enough photos that the filmstrip (96 px thumbnails) is wider than a phone, so the
        // pages show whether it keeps its sideways scroll to itself (data-scroll-x).
        for (let i = 0; i < STORY_PHOTO_COUNT; i++) {
            const res = await request.put(`/api/stories/${seed.storyId}/media`, {
                multipart: { file: { name: `layoutcheck-story-${i}.png`, mimeType: 'image/png', buffer: PNG_BYTES } },
            });
            expect(res.ok(), await res.text()).toBeTruthy();
            seed.storyPhotos = (await res.json()).metadata.assets;
        }
        expect(seed.storyPhotos).toHaveLength(STORY_PHOTO_COUNT);
    });

    test.afterAll(async ({ request }) => {
        if (seed.storyId) await request.delete(`/api/stories/${seed.storyId}`);
        if (seed.personId) {
            await request.delete(`/api/people/${seed.personId}/media/${seed.photo}?permanent=true`);
            await request.delete(`/api/people/${seed.personId}`);
        }
    });

    for (const route of ROUTES) {
        test(route.name, async ({ page }, testInfo) => {
            fixmeAt(testInfo, route.fixme);

            await page.addInitScript(({ personId, vizMode }) => {
                localStorage.setItem('legacy-graph-focal-v1', JSON.stringify({ state: { focalPersonId: personId }, version: 1 }));
                if (vizMode) {
                    localStorage.setItem('dashboard-state-v1', JSON.stringify({ vizMode }));
                }
            }, { personId: seed.personId, vizMode: route.vizMode });

            await page.goto(route.path());
            await route.ready(page);

            await checkLayout(page, { primary: route.primary?.(page) });
        });
    }

    // The person page's tabs (SPECIFICATION.md §6.5.1): the route test above sees only the pane
    // that is open first, so each one is checked here, on phones (tabs) and tablets (drawer).
    test('Person detail panes', async ({ page }, testInfo) => {
        const width = widthOf(testInfo);
        test.skip(width === 'desktop', 'the desktop shows every column at once');
        await page.goto(`/people/${seed.personId}`);
        await expect(page.getByRole('heading', { name: seed.personName })).toBeAttached();

        const checkPane = async (name: string, pane: Locator) => {
            await page.evaluate(async () => { await document.fonts.ready; });
            expect.soft(await offscreenControls(page), `${name}: controls outside the viewport`).toEqual([]);
            expect.soft(await sidewaysScrollers(page), `${name}: boxes that scroll sideways`).toEqual([]);
            expect.soft(await focusProblems(page, pane), `${name}: focusing a control`).toEqual([]);
        };
        const photo = page.locator(`img[alt="${displayName(seed.photo)}"]`);
        const openTab = (scope: Page | Locator, name: string) => scope.getByRole('tab', { name, exact: true }).click();

        if (width === 'mobile') {
            // The open tab's own panel (More holds a second tab list, so take the outer one)
            const panel = page.getByRole('tabpanel').first();
            await expect(page.getByRole('tab')).toHaveText(['Profile', 'Timeline', 'Media', 'Notebook', 'More']);
            await openTab(page, 'Timeline');
            await expect(panel.getByText('Springfield')).toBeVisible();
            await checkPane('Timeline', panel);
            await openTab(page, 'Media');
            await expect(panel.locator(photo)).toBeVisible();
            await checkPane('Media', panel);
            await openTab(page, 'Notebook');
            await expect(panel.getByRole('button', { name: 'Edit' })).toBeVisible();
            await checkPane('Notebook', panel);
            await openTab(page, 'More');
            await expect(panel.getByText('No GEDCOM data available')).toBeVisible();
            await checkPane('More', panel);
        } else {
            await page.getByRole('button', { name: 'Context', exact: true }).click();
            const drawer = page.getByRole('dialog', { name: 'Context' });
            await expect(drawer.locator(photo)).toBeVisible();
            // Measured once the drawer has slid in
            await expect(drawer).toBeInViewport({ ratio: 1 });
            await checkPane('Assets', drawer.getByRole('tabpanel'));
            await openTab(drawer, 'Notebook');
            await expect(drawer.getByRole('button', { name: 'Edit' })).toBeVisible();
            await checkPane('Notebook', drawer.getByRole('tabpanel'));
            await openTab(drawer, 'GEDCOM');
            await expect(drawer.getByText('No GEDCOM data available')).toBeVisible();
            await checkPane('GEDCOM', drawer.getByRole('tabpanel'));
        }
    });
});

test.describe('Responsive layout: login page', () => {
    // The :5173/:3000 pair has no logins, so it never shows the login page. The production
    // build on :3001 has one (as in self-hosted-login.test.ts).
    test.use({ baseURL: 'http://localhost:3001' });

    test('login page', async ({ page }) => {
        await page.goto('/');
        await expect(page.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();

        await checkLayout(page, { primary: page.getByRole('button', { name: 'Sign in', exact: true }) });
    });
});

test.describe('Responsive layout: hydration overlay', () => {
    test('hydration overlay', async ({ page }) => {
        // The real backend finishes loading before the page does, and the overlay renders
        // nothing once loading is done, so the loading state is faked.
        await page.route('**/api/system/status', async route => {
            const res = await route.fetch();
            await route.fulfill({ response: res, json: { ...(await res.json()), hydrationState: 'loading' } });
        });
        await page.route('**/api/system/hydration/stream', route => route.fulfill({
            status: 200,
            contentType: 'text/event-stream',
            // retry: the EventSource reconnects when this response ends; an hour keeps it
            // from reconnecting during the test (a reconnect would get the same event).
            body: 'retry: 3600000\nevent: progress\ndata: {"phase":"Parsing people","percent":42,"loaded":42,"total":100}\n\n',
        }));

        await page.goto('/');
        const heading = page.getByRole('heading', { name: 'Initializing LegacyGraph' });
        await expect(heading).toBeVisible();
        await expect(page.getByText('42 / 100 files')).toBeVisible();

        // The overlay has no controls, so the other checks don't apply: its card must be
        // wholly on screen, and the overlay no wider than the viewport. (The page underneath
        // is covered by the other tests.)
        await page.evaluate(async () => { await document.fonts.ready; });
        const card = heading.locator('..');
        await expect(card).toBeInViewport({ ratio: 1 });
        const overlay = heading.locator('xpath=ancestor::div[contains(@class, "fixed")][1]');
        expect(await overlay.evaluate(o => o.scrollWidth <= o.clientWidth)).toBe(true);
    });
});
