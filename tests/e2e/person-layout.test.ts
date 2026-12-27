import { test, expect, type Locator, type Page } from '@playwright/test';

// The person page by width (SPECIFICATION.md §6.5.1, docs/responsive-plan.md step 3): three
// resizable, collapsible columns on desktop; two columns and a Context drawer on tablets; one
// column with tabs on phones. Each test sets its own viewport; responsive.test.ts checks that
// nothing overflows.

const DESKTOP = { width: 1440, height: 900 };
const TABLET = { width: 820, height: 1180 };
const MOBILE = { width: 390, height: 844 };

/** Invented names only (CLAUDE.md rule 8). */
const seed = { parentId: '', childId: '', parentName: '', childName: '', photo: '' };

const PNG_BYTES = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

const profile = (page: Page) => page.getByRole('region', { name: 'Profile' });
const timeline = (page: Page) => page.getByRole('region', { name: 'Timeline' });
const context = (page: Page) => page.getByRole('region', { name: 'Context' });
const drawer = (page: Page) => page.getByRole('dialog', { name: 'Context' });
const contextButton = (page: Page) => page.getByRole('banner').getByRole('button', { name: 'Context', exact: true });
const tab = (scope: Page | Locator, name: string) => scope.getByRole('tab', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function open(page: Page, size: { width: number; height: number }, id = seed.parentId, name = seed.parentName) {
    await page.setViewportSize(size);
    await page.goto(`/people/${id}`);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

async function widthOf(locator: Locator): Promise<number> {
    return (await locator.boundingBox())!.width;
}

test.beforeAll(async ({ request }) => {
    await expect.poll(async () => {
        const res = await request.get('/api/system/status');
        return res.ok() ? (await res.json()).hydrationState : res.status();
    }, { message: 'backend hydrated', timeout: 60_000 }).toBe('ready');

    const suffix = Date.now().toString(36).replace(/[^a-z]/g, '');
    seed.parentName = `Leopoldine Panels${suffix}`;
    seed.childName = `Barnaby Panels${suffix}`;
    const parent = await request.post('/api/people', {
        data: {
            names: [{ first: 'Leopoldine', last: `Panels${suffix}`, primary: true }],
            sex: 'F',
            events: [{ id: `panels-birth-${suffix}`, type: 'birth', date: '1880', sort_date: '1880-01-01', description: 'Born by the lake' }],
        },
    });
    expect(parent.ok(), await parent.text()).toBeTruthy();
    seed.parentId = (await parent.json()).id;
    const child = await request.post('/api/people', {
        data: {
            names: [{ first: 'Barnaby', last: `Panels${suffix}`, primary: true }],
            sex: 'M',
            events: [],
            relationships: { parents: [{ id: seed.parentId, type: 'biological' }] },
        },
    });
    expect(child.ok(), await child.text()).toBeTruthy();
    seed.childId = (await child.json()).id;
    seed.photo = `panels-photo-${suffix}.png`;
    const upload = await request.put(`/api/people/${seed.parentId}/media`, {
        multipart: { file: { name: seed.photo, mimeType: 'image/png', buffer: PNG_BYTES } },
    });
    expect(upload.ok(), await upload.text()).toBeTruthy();
});

test.afterAll(async ({ request }) => {
    if (seed.childId) await request.delete(`/api/people/${seed.childId}`);
    if (seed.parentId) {
        await request.delete(`/api/people/${seed.parentId}/media/${seed.photo}?permanent=true`);
        await request.delete(`/api/people/${seed.parentId}`);
    }
});

test.describe('desktop: three collapsible columns', () => {
    test('each column collapses to a strip and expands again, keeping focus', async ({ page }) => {
        await open(page, DESKTOP);
        for (const [name, region] of [['Profile', profile], ['Timeline', timeline], ['Context', context]] as const) {
            const before = await widthOf(region(page));
            await button(page, `Collapse ${name}`).click();
            await expect(region(page)).toBeHidden();
            const expand = button(page, `Expand ${name}`);
            await expect(expand).toBeFocused();
            expect(await widthOf(expand)).toBeLessThanOrEqual(40);

            await expand.press('Enter');
            await expect(button(page, `Collapse ${name}`)).toBeFocused();
            await expect.poll(async () => Math.abs(await widthOf(region(page)) - before)).toBeLessThanOrEqual(2);
        }
    });

    test('the last open column cannot be collapsed', async ({ page }) => {
        await open(page, DESKTOP);
        await button(page, 'Collapse Profile').click();
        await button(page, 'Collapse Timeline').click();
        await expect(profile(page)).toBeHidden();
        await expect(timeline(page)).toBeHidden();
        await expect(button(page, 'Collapse Context')).toBeDisabled();
        // It has the page to itself
        const main = await widthOf(page.getByRole('main'));
        expect(await widthOf(context(page))).toBeGreaterThan(main - 90);
        await button(page, 'Expand Timeline').click();
        await expect(timeline(page)).toBeVisible();
        await expect(profile(page)).toBeHidden();
    });

    test('collapsed columns and dragged sizes are kept while moving between people', async ({ page }) => {
        await open(page, DESKTOP);
        const handle = page.getByRole('separator', { name: 'Resize Profile' });
        const box = (await handle.boundingBox())!;
        const before = await widthOf(profile(page));
        await page.mouse.move(box.x + box.width / 2, box.y + 300);
        await page.mouse.down();
        await page.mouse.move(box.x + 90, box.y + 300, { steps: 5 });
        await page.mouse.up();
        const dragged = await widthOf(profile(page));
        expect(dragged).toBeGreaterThan(before + 50);
        await button(page, 'Collapse Context').click();

        await profile(page).getByRole('link', { name: seed.childName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await expect(button(page, 'Expand Context')).toBeVisible();
        await button(page, 'Expand Context').click();
        await expect.poll(async () => Math.abs(await widthOf(profile(page)) - dragged)).toBeLessThanOrEqual(2);

        // For the session only: a reload starts from the defaults
        await page.reload();
        await expect(context(page)).toBeVisible();
        await expect.poll(async () => Math.abs(await widthOf(profile(page)) - before)).toBeLessThanOrEqual(2);
    });

    test('dragging a column past its minimum collapses it', async ({ page }) => {
        await open(page, DESKTOP);
        const handle = page.getByRole('separator', { name: 'Resize Profile' });
        const box = (await handle.boundingBox())!;
        const left = (await profile(page).boundingBox())!.x;
        await page.mouse.move(box.x + box.width / 2, box.y + 300);
        await page.mouse.down();
        await page.mouse.move(left + 20, box.y + 300, { steps: 8 });
        await page.mouse.up();
        await expect(button(page, 'Expand Profile')).toBeVisible();
        await expect(profile(page)).toBeHidden();
        await button(page, 'Expand Profile').click();
        await expect.poll(() => widthOf(profile(page))).toBeGreaterThan(150);
    });

    test('a strip keeps its width when the window is resized', async ({ page }) => {
        await open(page, DESKTOP);
        await button(page, 'Collapse Profile').click();
        await page.setViewportSize({ width: 1920, height: 1000 });
        await expect.poll(() => widthOf(button(page, 'Expand Profile'))).toBeLessThanOrEqual(40);
        await expect(profile(page)).toBeHidden();
    });

    test('expanding a column leaves the others open, however narrow they were dragged', async ({ page }) => {
        await open(page, DESKTOP);
        const drag = async (name: string, dx: number) => {
            const box = (await page.getByRole('separator', { name }).boundingBox())!;
            await page.mouse.move(box.x + box.width / 2, box.y + 300);
            await page.mouse.down();
            await page.mouse.move(box.x + dx, box.y + 300, { steps: 8 });
            await page.mouse.up();
        };
        await drag('Resize Context', -300);
        await button(page, 'Collapse Context').click();
        await drag('Resize Profile', 190 - await widthOf(profile(page)));
        await button(page, 'Expand Context').click();
        await expect(context(page)).toBeVisible();
        await expect(profile(page)).toBeVisible();
        await expect(timeline(page)).toBeVisible();
    });

    test('a collapsed column keeps its scroll position', async ({ page, request }) => {
        const res = await request.post('/api/people', {
            data: {
                names: [{ first: 'Cornelius', last: 'Scrollcheck', primary: true }],
                sex: 'M',
                events: Array.from({ length: 40 }, (_, i) => ({
                    id: `scrollcheck-${i}`, type: 'residence', date: String(1900 + i), sort_date: `${1900 + i}-01-01`,
                    description: 'A house by the river. '.repeat(1 + i % 4),
                })),
            },
        });
        expect(res.ok(), await res.text()).toBeTruthy();
        const id = (await res.json()).id;
        try {
            await open(page, DESKTOP, id, 'Cornelius Scrollcheck');
            // Measuring rows it scrolled to can shift it: take where it settles
            const settled = async (scroller: Locator) => {
                let top = -1;
                await expect.poll(async () => {
                    const last = top;
                    top = await scroller.evaluate(e => e.scrollTop);
                    return top === last;
                }, { intervals: [300] }).toBe(true);
                return top;
            };
            const scroller = timeline(page).locator('.overflow-y-auto');
            await scroller.evaluate(e => { e.scrollTop = 900; });
            const before = await settled(scroller);
            expect(before).toBeGreaterThan(500);
            await button(page, 'Collapse Timeline').click();
            await expect(timeline(page)).toBeHidden();
            await button(page, 'Expand Timeline').click();
            await expect(timeline(page)).toBeVisible();
            expect(Math.abs(await settled(scroller) - before)).toBeLessThanOrEqual(2);
        } finally {
            await request.delete(`/api/people/${id}`);
        }
    });

    test('cancelled notebook text does not come back', async ({ page }) => {
        await open(page, DESKTOP);
        await tab(page, 'Notebook').click();
        await button(page, 'Edit').click();
        await page.locator('[contenteditable="true"]').first().click();
        await page.keyboard.type('Never mind this');
        await button(page, 'Cancel').click();
        await button(page, 'Edit').click();
        await expect(page.locator('[contenteditable="true"]').first()).toBeVisible();
        await expect(page.getByText('Never mind this')).toHaveCount(0);
    });

    test('the open notebook changes with the person', async ({ page, request }) => {
        const notes = { scrapbook_md: 'Barnaby kept bees' };
        const res = await request.put(`/api/people/${seed.childId}`, { data: notes });
        expect(res.ok(), await res.text()).toBeTruthy();
        await open(page, DESKTOP, seed.childId, seed.childName);
        await tab(page, 'Notebook').click();
        await expect(context(page).getByText(notes.scrapbook_md)).toBeVisible();
        // There and back, so the second visit comes from the cache
        await profile(page).getByRole('link', { name: seed.parentName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.parentName })).toBeVisible();
        await expect(context(page).getByText(notes.scrapbook_md)).toHaveCount(0);
        await page.goBack();
        await expect(context(page).getByText(notes.scrapbook_md)).toBeVisible();
        await page.goForward();
        await expect(page.getByRole('heading', { level: 1, name: seed.parentName })).toBeVisible();
        await expect(context(page).getByText(notes.scrapbook_md)).toHaveCount(0);
    });

    test('a notebook edit left open never reaches the next person', async ({ page, request }) => {
        const saved = 'Barnaby kept geese';
        const res = await request.put(`/api/people/${seed.childId}`, { data: { scrapbook_md: saved } });
        expect(res.ok(), await res.text()).toBeTruthy();
        // From the child, so they are cached when the page comes back to them
        await open(page, DESKTOP, seed.childId, seed.childName);
        await tab(page, 'Notebook').click();
        await expect(context(page).getByText(saved)).toBeVisible();
        await profile(page).getByRole('link', { name: seed.parentName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.parentName })).toBeVisible();
        await button(page, 'Edit').click();
        await page.locator('[contenteditable="true"]').first().click();
        await page.keyboard.type('Only about Leopoldine');
        // The editor reports its text late; leaving its tab hands it to the page at once
        await tab(page, 'Assets').click();
        await tab(page, 'Notebook').click();
        await expect(context(page).getByText('Only about Leopoldine')).toBeVisible();

        await page.goBack();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await expect(context(page).getByText(saved)).toBeVisible();
        await expect(page.getByText('Only about Leopoldine')).toHaveCount(0);
        await button(page, 'Edit').click();
        await button(page, 'Save').click();
        await expect(page.getByText('Notebook saved.')).toBeVisible();
        const child = await (await request.get(`/api/people/${seed.childId}`)).json();
        expect(child.scrapbook_md.trim()).toBe(saved);
    });

    test('a slow notebook save does not close the next person\'s edit', async ({ page }) => {
        await open(page, DESKTOP, seed.childId, seed.childName);
        await tab(page, 'Notebook').click();
        await profile(page).getByRole('link', { name: seed.parentName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.parentName })).toBeVisible();
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        await page.route(`**/api/people/${seed.parentId}`, async (route) => {
            if (route.request().method() === 'PUT') await held;
            await route.continue();
        });
        await button(page, 'Edit').click();
        await button(page, 'Save').click();
        await page.goBack();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await button(page, 'Edit').click();
        release();
        await expect(page.getByText('Notebook saved.')).toBeVisible();
        await expect(button(page, 'Save')).toBeVisible();
    });

    test('the notebook follows changes made elsewhere, on screen and in a new edit', async ({ page, request }) => {
        const put = async (data: object) => {
            const res = await request.put(`/api/people/${seed.childId}`, { data });
            expect(res.ok(), await res.text()).toBeTruthy();
        };
        await put({ scrapbook_md: 'The first notes' });
        await open(page, DESKTOP, seed.childId, seed.childName);
        await tab(page, 'Notebook').click();
        await expect(context(page).getByText('The first notes')).toBeVisible();
        await put({ scrapbook_md: 'Notes from someone else' });
        // Any save here refetches the person
        await page.getByRole('button', { name: /^Mark private/ }).click();
        await page.getByRole('button', { name: 'Overwrite' }).click();
        await expect(context(page).getByText('Notes from someone else')).toBeVisible();
        await button(page, 'Edit').click();
        await button(page, 'Save').click();
        await expect(page.getByText('Notebook saved.')).toBeVisible();
        const child = await (await request.get(`/api/people/${seed.childId}`)).json();
        expect(child.scrapbook_md.trim()).toBe('Notes from someone else');
        await put({ private: false });
    });

    test.describe('while a notebook save is slow', () => {
        /** Holds the first save of `id` until released, then answers it with `status` if given. */
        async function holdSave(page: Page, id: string, status?: number) {
            let release = () => {};
            const held = new Promise<void>(resolve => { release = resolve; });
            let puts = 0;
            await page.route(`**/api/people/${id}`, async (route) => {
                if (route.request().method() !== 'PUT' || puts++ > 0) return route.continue();
                await held;
                return status ? route.fulfill({ status, json: { error: 'Disk full' } }) : route.continue();
            });
            return () => release();
        }
        const editor = (page: Page) => page.locator('[contenteditable="true"]').first();
        const notes = async (page: Page, id: string) =>
            ((await (await page.request.get(`/api/people/${id}`)).json()).scrapbook_md as string).trim();
        async function openNotebook(page: Page) {
            const res = await page.request.put(`/api/people/${seed.parentId}`, { data: { scrapbook_md: 'Old' } });
            expect(res.ok(), await res.text()).toBeTruthy();
            await open(page, DESKTOP);
            await tab(page, 'Notebook').click();
            await expect(context(page).getByText('Old', { exact: true })).toBeVisible();
        }
        async function typeAndSave(page: Page, text: string) {
            await button(page, 'Edit').click();
            await editor(page).click();
            await page.keyboard.type(text);
            await expect(editor(page)).toContainText(text);
            await button(page, 'Save').click();
        }
        async function goTo(page: Page, name: string) {
            await profile(page).getByRole('link', { name }).click();
            await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
        }

        test('text typed after Save keeps the editor open', async ({ page }) => {
            await openNotebook(page);
            const release = await holdSave(page, seed.parentId);
            await typeAndSave(page, 'First ');
            await editor(page).click();
            await page.keyboard.type('Second ');
            await expect(editor(page)).toContainText('Second');
            release();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
            await expect(button(page, 'Save')).toBeVisible();
            await button(page, 'Save').click();
            await expect(button(page, 'Edit')).toBeVisible();
            const saved = await notes(page, seed.parentId);
            expect(saved).toContain('First');
            expect(saved).toContain('Second');
        });

        test('coming back shows the text being saved, and a new edit builds on it', async ({ page }) => {
            await openNotebook(page);
            const release = await holdSave(page, seed.parentId);
            await typeAndSave(page, 'First ');
            await goTo(page, seed.childName);
            await goTo(page, seed.parentName);
            await expect(context(page).getByText('First')).toBeVisible();
            await button(page, 'Edit').click();
            await editor(page).click();
            await page.keyboard.type('Second ');
            await expect(editor(page)).toContainText('Second');
            release();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
            await expect(button(page, 'Save')).toBeVisible();
            await button(page, 'Save').click();
            await expect(button(page, 'Edit')).toBeVisible();
            const saved = await notes(page, seed.parentId);
            expect(saved).toContain('First');
            expect(saved).toContain('Second');
        });

        test('a failure is reported even after saving someone else\'s notebook', async ({ page }) => {
            await openNotebook(page);
            const release = await holdSave(page, seed.parentId, 500);
            await typeAndSave(page, 'First ');
            await goTo(page, seed.childName);
            await button(page, 'Edit').click();
            await button(page, 'Save').click();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
            release();
            await expect(page.getByText(`Failed to save ${seed.parentName}'s notebook.`)).toBeVisible();
            // The text is not lost: the next edit of that notebook starts from it
            await goTo(page, seed.parentName);
            await expect(context(page).getByText('Old', { exact: true })).toBeVisible();
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('First');
            await button(page, 'Save').click();
            await expect(button(page, 'Edit')).toBeVisible();
            expect(await notes(page, seed.parentId)).toContain('First');
            // Once: a later edit starts from what is saved
            await button(page, 'Edit').click();
            await button(page, 'Cancel').click();
            await expect(context(page).getByText('First')).toBeVisible();
        });

        test('text kept from a failed save gives way to a later save that succeeds', async ({ page }) => {
            await openNotebook(page);
            const release = await holdSave(page, seed.parentId, 500);
            await typeAndSave(page, 'First ');
            await page.getByRole('link', { name: 'Back to People' }).click();
            await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
            await page.goBack();
            await tab(page, 'Notebook').click();
            await expect(context(page).getByText('First')).toBeVisible();
            await typeAndSave(page, 'Second ');
            release();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
            await expect(button(page, 'Edit')).toBeVisible();
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('Second');
            await expect(editor(page)).toContainText('First');
            // Nothing was lost, so there is nothing to report
            await expect(page.getByText(/^Failed to save/)).toHaveCount(0);
        });

        test('a failure while the notebook is being edited again keeps the text through Cancel', async ({ page }) => {
            await openNotebook(page);
            const release = await holdSave(page, seed.parentId, 500);
            await typeAndSave(page, 'First ');
            await goTo(page, seed.childName);
            await goTo(page, seed.parentName);
            await button(page, 'Edit').click();
            release();
            await expect(page.getByText(`Failed to save ${seed.parentName}'s notebook.`)).toBeVisible();
            await button(page, 'Cancel').click();
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('First');
            // Cancelling the edit that started from it discards it
            await button(page, 'Cancel').click();
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('Old');
            await expect(editor(page)).not.toContainText('First');
        });

        test('an edit reopened during a save still conflicts with a change made elsewhere', async ({ page }) => {
            await openNotebook(page);
            await button(page, 'Edit').click();
            await editor(page).click();
            await page.keyboard.type('Mine ');
            await expect(editor(page)).toContainText('Mine');
            // Someone else saves, and the page takes in their version
            const theirs = await page.request.put(`/api/people/${seed.parentId}`, { data: { scrapbook_md: 'Theirs' } });
            expect(theirs.ok()).toBeTruthy();
            await page.getByRole('button', { name: 'Mark private' }).click();
            await expect(button(page, 'Overwrite')).toBeVisible();
            const release = await holdSave(page, seed.parentId);
            await button(page, 'Save').click();
            await button(page, 'Cancel').click();
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('Mine');
            release();
            await expect(page.getByText(`Failed to save ${seed.parentName}'s notebook.`)).toBeVisible();
            await button(page, 'Save').click();
            await expect(page.getByRole('dialog').getByRole('textbox', { name: 'Their version' })).toHaveValue('Theirs');
            expect(await notes(page, seed.parentId)).toBe('Theirs');
        });

        test('an edit reopened during a save starts from its text, not from an older failed one', async ({ page }) => {
            await openNotebook(page);
            const failFirst = await holdSave(page, seed.parentId, 500);
            await typeAndSave(page, 'First ');
            failFirst();
            await expect(page.getByText('Failed to save notebook.')).toBeVisible();
            await page.unrouteAll();
            const release = await holdSave(page, seed.parentId);
            await editor(page).click();
            await page.keyboard.type('Second ');
            await expect(editor(page)).toContainText('Second');
            await button(page, 'Save').click();
            await goTo(page, seed.childName);
            await goTo(page, seed.parentName);
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('Second');
            release();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
        });

        test('a save whose answer is lost is not taken for someone else\'s change', async ({ page }) => {
            const conflict = page.getByRole('dialog', { name: /^Someone else changed/ });
            // Written, but the connection breaks before the answer
            const loseAnswer = async () => {
                await page.route(`**/api/people/${seed.parentId}`, async (route) => {
                    if (route.request().method() !== 'PUT') return route.continue();
                    await route.fetch();
                    return route.abort('connectionreset');
                });
            };
            const typeMore = async (text: string) => {
                await editor(page).click();
                await page.keyboard.type(text);
                await expect(editor(page)).toContainText(text.trim());
            };
            await openNotebook(page);
            await loseAnswer();
            await typeAndSave(page, 'First ');
            await expect(page.getByText('Failed to save notebook.')).toBeVisible();
            expect(await notes(page, seed.parentId)).toContain('First');
            await page.unrouteAll();
            // The next save goes through, and so does one of what is typed during it
            const release = await holdSave(page, seed.parentId);
            await typeMore('Second ');
            await button(page, 'Save').click();
            await typeMore('Third ');
            release();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
            await expect(conflict).toHaveCount(0);
            await button(page, 'Save').click();
            await expect(button(page, 'Edit')).toBeVisible();
            expect(await notes(page, seed.parentId)).toContain('Third');

            // Someone else's change on top of it is still theirs
            await loseAnswer();
            await typeAndSave(page, 'Fourth ');
            await expect(page.getByText('Failed to save notebook.').last()).toBeVisible();
            await expect.poll(() => notes(page, seed.parentId)).toContain('Fourth');
            await page.unrouteAll();
            expect((await page.request.put(`/api/people/${seed.parentId}`, { data: { scrapbook_md: 'Theirs' } })).ok()).toBeTruthy();
            await button(page, 'Save').click();
            await expect(conflict).toBeVisible();
            expect(await notes(page, seed.parentId)).toBe('Theirs');
        });

        test('a save queued behind one whose answer is lost goes through', async ({ page }) => {
            await openNotebook(page);
            // Every write has these asked for again; they never answer
            await page.route(/\/api\/(system\/git-status|stats)$/, () => {});
            let release = () => {};
            const held = new Promise<void>(resolve => { release = resolve; });
            let puts = 0;
            await page.route(`**/api/people/${seed.parentId}`, async (route) => {
                if (route.request().method() !== 'PUT' || puts++ > 0) return route.continue();
                await held;
                await route.fetch();
                return route.abort('connectionreset');
            });
            await typeAndSave(page, 'First ');
            await editor(page).click();
            await page.keyboard.type('Second ');
            await expect(editor(page)).toContainText('Second');
            await button(page, 'Save').click();
            release();
            await expect(page.getByText('Notebook saved.')).toBeVisible();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            expect(await notes(page, seed.parentId)).toContain('Second');
        });

        test('text kept from a failed save is gone after signing out', async ({ page }) => {
            let username: string | null = 'anna';
            await page.route('**/api/auth/*', async (route) => {
                const path = new URL(route.request().url()).pathname;
                if (path.endsWith('/logout')) username = null;
                if (path.endsWith('/login')) username = 'anna';
                return route.fulfill({ json: { authEnabled: true, username, role: username && 'admin' } });
            });
            await openNotebook(page);
            const release = await holdSave(page, seed.parentId, 500);
            await typeAndSave(page, 'First ');
            await goTo(page, seed.childName);
            release();
            await expect(page.getByText(`Failed to save ${seed.parentName}'s notebook.`)).toBeVisible();
            await page.getByRole('button', { name: /^Sign out/ }).click();
            await page.getByLabel('Username').fill('anna');
            await page.getByLabel('Password').fill('not-a-real-password');
            await page.getByRole('button', { name: 'Sign in' }).click();
            await goTo(page, seed.parentName);
            await tab(page, 'Notebook').click();
            await button(page, 'Edit').click();
            await expect(editor(page)).toContainText('Old');
            await expect(editor(page)).not.toContainText('First');
        });

        for (const next of ['a relative', 'another page'] as const) {
            test(`a save queued behind another one still lands after moving to ${next}`, async ({ page }) => {
                await openNotebook(page);
                const release = await holdSave(page, seed.parentId);
                await typeAndSave(page, 'First ');
                await editor(page).click();
                await page.keyboard.type('Second ');
                await expect(editor(page)).toContainText('Second');
                await button(page, 'Save').click();
                if (next === 'a relative') {
                    await goTo(page, seed.childName);
                    await button(page, 'Edit').click();
                } else {
                    await page.getByRole('link', { name: 'Back to People' }).click();
                    await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
                }
                release();
                await expect.poll(() => notes(page, seed.parentId)).toContain('Second');
                await expect(page.getByText(/^Failed to save/)).toHaveCount(0);
            });
        }
    });

    test('text typed in the notebook survives a collapse', async ({ page }) => {
        await open(page, DESKTOP);
        await tab(page, 'Notebook').click();
        await button(page, 'Edit').click();
        await page.locator('[contenteditable="true"]').first().click();
        await page.keyboard.type('Typed before collapsing');
        await button(page, 'Collapse Context').click();
        await button(page, 'Expand Context').click();
        await expect(page.locator('[contenteditable="true"]')).toContainText('Typed before collapsing');
    });
});

test.describe('tablet: two columns and a Context drawer', () => {
    test('a toast can be used while the drawer is open, which stays open', async ({ page }) => {
        await open(page, TABLET);
        let puts = 0;
        await page.route(`**/api/people/${seed.parentId}`, async (route) => {
            if (route.request().method() !== 'PUT' || puts++ > 0) return route.continue();
            const current = await (await page.request.get(`/api/people/${seed.parentId}`)).json();
            return route.fulfill({
                status: 409,
                json: { code: 'CONFLICT', error: 'Changed', current, current_version: current._version, modified_by: 'bob', modified_at: null },
            });
        });
        // A conflict toast (Overwrite), then the drawer over it
        await page.getByRole('button', { name: 'Mark private' }).click();
        await expect(button(page, 'Overwrite')).toBeVisible();
        await contextButton(page).click();
        await expect(drawer(page)).toBeVisible();
        await page.locator('[data-sonner-toast]').getByText('Overwrite').click();
        await expect.poll(() => puts).toBe(2);
        await expect(drawer(page)).toBeVisible();
        const undo = await page.request.put(`/api/people/${seed.parentId}`, { data: { private: false } });
        expect(undo.ok()).toBeTruthy();
    });

    test('no top bar control covers another on a narrow tablet, however long the name', async ({ page, request }) => {
        const name = 'Maximiliane Theodora Wolkenstein-Hohenfels';
        const [first, middle, last] = name.split(' ');
        const res = await request.post('/api/people', {
            data: { names: [{ first: `${first} ${middle}`, last, primary: true }], sex: 'F', events: [] },
        });
        expect(res.ok(), await res.text()).toBeTruthy();
        const { id } = await res.json();
        try {
            await open(page, { width: 768, height: 1024 }, id, name);
            const boxes = await page.getByRole('banner').locator('a, button, h1').evaluateAll(els => els.map((e) => {
                const r = e.getBoundingClientRect();
                return { name: e.getAttribute('aria-label') ?? e.textContent, left: r.left, right: r.right, width: r.width };
            }));
            for (const [i, box] of boxes.entries()) {
                if (i > 0) expect(box.left, `${box.name} after ${boxes[i - 1].name}`).toBeGreaterThanOrEqual(boxes[i - 1].right);
            }
            expect(boxes.find(b => b.name === name)!.width).toBeGreaterThan(100);
            await contextButton(page).click();
            await expect(drawer(page)).toBeVisible();
        } finally {
            await request.delete(`/api/people/${id}`);
        }
    });

    test('the Context button opens a drawer that closes and returns focus', async ({ page }) => {
        await open(page, TABLET);
        await expect(profile(page)).toBeVisible();
        await expect(timeline(page).getByText('Born by the lake')).toBeVisible();
        await expect(page.getByRole('separator')).toHaveCount(0);
        await expect(page.getByRole('tab')).toHaveCount(0);

        await contextButton(page).click();
        await expect(tab(drawer(page), 'Assets')).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press('Escape');
        await expect(drawer(page)).toBeHidden();
        await expect(contextButton(page)).toBeFocused();

        // The tab is kept
        await contextButton(page).click();
        await tab(drawer(page), 'History').click();
        await drawer(page).getByRole('button', { name: 'Close' }).click();
        await contextButton(page).click();
        await expect(tab(drawer(page), 'History')).toHaveAttribute('aria-selected', 'true');
    });

    test('a photo opened from the drawer is usable, and Escape closes only the photo', async ({ page }) => {
        await open(page, TABLET);
        await contextButton(page).click();
        // Upload from inside the drawer, too (its file input is outside)
        const chooser = page.waitForEvent('filechooser');
        await drawer(page).getByRole('button', { name: 'Browse files' }).click();
        await chooser;
        await expect(drawer(page)).toBeVisible();

        await drawer(page).getByTitle('View full size').click();
        const crop = page.getByRole('button', { name: 'Crop avatar' });
        await expect(crop).toBeVisible();
        await crop.click({ trial: true });

        await page.keyboard.press('Escape');
        await expect(crop).toBeHidden();
        await expect(drawer(page)).toBeVisible();
    });

    test('text typed just before the drawer closes is kept and can be saved', async ({ page, request }) => {
        await open(page, TABLET, seed.childId, seed.childName);
        await contextButton(page).click();
        await tab(drawer(page), 'Notebook').click();
        await drawer(page).getByRole('button', { name: 'Edit' }).click();
        await drawer(page).locator('[contenteditable="true"]').first().click();
        await page.keyboard.type('Typed just before closing');
        await drawer(page).getByRole('button', { name: 'Close' }).click();
        await expect(drawer(page)).toBeHidden();

        await contextButton(page).click();
        await expect(drawer(page).locator('[contenteditable="true"]')).toContainText('Typed just before closing');
        await drawer(page).getByRole('button', { name: 'Save' }).click();
        await expect.poll(async () => (await (await request.get(`/api/people/${seed.childId}`)).json()).scrapbook_md)
            .toContain('Typed just before closing');
    });

    test('uploading a photo from the profile works with the drawer closed', async ({ page }) => {
        await open(page, TABLET, seed.childId, seed.childName);
        const chooser = page.waitForEvent('filechooser');
        await page.getByTitle('Upload a photo').click();
        await chooser;
    });
});

test.describe('phone: one column with tabs', () => {
    test('shows one pane at a time', async ({ page }) => {
        await open(page, MOBILE);
        await expect(page.getByRole('tab')).toHaveText(['Profile', 'Timeline', 'Media', 'Notebook', 'More']);
        await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('link', { name: seed.childName })).toBeVisible();
        await expect(page.getByText('Born by the lake')).toHaveCount(0);

        await tab(page, 'Timeline').click();
        await expect(page.getByText('Born by the lake')).toBeVisible();
        await tab(page, 'Media').click();
        await expect(button(page, 'Browse files')).toBeVisible();
        await tab(page, 'Notebook').click();
        await expect(button(page, 'Edit')).toBeVisible();

        await tab(page, 'More').click();
        await expect(tab(page, 'GEDCOM')).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByText('No GEDCOM data available')).toBeVisible();
        await tab(page, 'History').click();
        await expect(page.getByText('No GEDCOM data available')).toHaveCount(0);
        await expect(tab(page, 'More')).toHaveAttribute('aria-selected', 'true');
    });

    test('tab lists scroll sideways inside themselves', async ({ page }) => {
        await open(page, { width: 260, height: 844 });
        // The font swap widens the tabs
        await page.evaluate(async () => { await document.fonts.ready; });
        const list = page.getByRole('tablist');
        await expect(list).toHaveAttribute('data-scroll-x', /.*/);
        expect(await list.evaluate(e => e.scrollWidth > e.clientWidth)).toBe(true);
        expect(await list.evaluate(e => e.scrollHeight <= e.clientHeight)).toBe(true);
        await tab(page, 'More').click();
        // It scrolls by whole pixels, so up to half a pixel of the tab may stay outside
        await expect(tab(page, 'More')).toBeInViewport({ ratio: 0.98 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test('a relative opens on their Profile, from the top', async ({ page }) => {
        await open(page, { width: 390, height: 400 });
        await page.getByRole('link', { name: seed.childName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await page.getByTestId('page-body').getByRole('link', { name: seed.parentName }).click();
        await expect(page.getByRole('heading', { level: 1, name: seed.parentName })).toBeVisible();
        await expect(page.getByTitle('Click to edit name')).toBeInViewport();

        await tab(page, 'Media').click();
        await page.goBack();
        await expect(page.getByRole('heading', { level: 1, name: seed.childName })).toBeVisible();
        await expect(tab(page, 'Profile')).toHaveAttribute('aria-selected', 'true');
    });

    test('turning the phone keeps the open photo and what is being typed about it', async ({ page }) => {
        await open(page, MOBILE);
        await tab(page, 'Media').click();
        await page.getByTitle('View full size').click();
        const name = seed.photo.replace('.png', '').replace(/-/g, ' ');
        await page.getByRole('button', { name }).click();
        const field = page.getByPlaceholder(name);
        await field.fill('A half-typed name');

        await page.setViewportSize({ width: MOBILE.height, height: MOBILE.width });
        await expect(drawer(page)).toBeVisible();
        await expect(field).toHaveValue('A half-typed name');
        await expect(field).toBeFocused();
        // Usable there, and its backdrop closes only the photo
        await page.getByRole('button', { name: 'Crop avatar' }).click({ trial: true });
        await page.mouse.click(4, 4);
        await expect(field).toBeHidden();
        await expect(drawer(page)).toBeVisible();
    });

    test('a dialog open while the phone is turned stays on top', async ({ page }) => {
        await open(page, MOBILE);
        await tab(page, 'Media').click();
        await page.getByRole('button', { name: 'Search existing assets' }).click();
        const picker = page.getByRole('dialog', { name: 'Link Existing Assets' });
        await expect(picker).toBeVisible();
        await page.setViewportSize({ width: MOBILE.height, height: MOBILE.width });
        await picker.getByRole('button', { name: 'Images', exact: true }).click();
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
        await expect(drawer(page)).toBeVisible();
    });

    test('turning the phone keeps the open pane and the text being typed', async ({ page }) => {
        await open(page, MOBILE);
        await tab(page, 'Notebook').click();
        await button(page, 'Edit').click();
        await page.locator('[contenteditable="true"]').first().click();
        // Turned at once: the editor's onChange is debounced, so the page hasn't got the text yet
        await page.keyboard.type('Typed on the phone');

        // 844 px wide is a tablet: the drawer is open on the same tab
        await page.setViewportSize({ width: MOBILE.height, height: MOBILE.width });
        await expect(tab(drawer(page), 'Notebook')).toHaveAttribute('aria-selected', 'true');
        await expect(drawer(page).locator('[contenteditable="true"]')).toContainText('Typed on the phone');

        await page.setViewportSize(MOBILE);
        await expect(tab(page, 'Notebook')).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('[contenteditable="true"]')).toContainText('Typed on the phone');
    });
});
