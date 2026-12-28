import { test, expect, type Locator, type Page } from '@playwright/test';
import { DESKTOP, MD, PERSON_ID, PHONE, PHOTO, STORY, button, dialog, editStory, fakeApi, fakePages, gotoPerson, openEvent, openPersonLightbox, still, type Size } from './fakePages';

// The fields for dates, places and people, wherever they are (SPECIFICATION.md §6.3.3 Entry
// Fields): what is typed, picked and offered can be read in full at every width.

const PLACES = [
    { name: 'Millbrook Valley', admin2Name: 'Saint Barnabas County', admin1Name: 'Northern Riverland', countryCode: 'US', lat: 41.33, lng: -74.12 },
    { name: 'Millbrook Valley', admin2Name: 'Orchard County', admin1Name: 'Northern Riverland', countryCode: 'US', lat: 42.5, lng: -75.5 },
    ...Array.from({ length: 6 }, (_, i) => ({ name: `Millbrook Valley ${i}`, admin2Name: 'Weir County', admin1Name: 'Riverland', countryCode: 'US', lat: 1, lng: 2 })),
];
const PICKED = 'Millbrook Valley, Orchard County, Northern Riverland, US';
const LONG_TITLE = 'The summer we all walked to the old mill by the river and back';
const WIDTHS: Size[] = [{ width: 320, height: 640 }, PHONE, MD, DESKTOP];

const placesApi = (page: Page) => page.route(url => url.pathname === '/api/places/search', route => route.fulfill({ json: PLACES }));
const storyPlace = (page: Page) => page.getByPlaceholder('Place (city, country…)');
const storyDate = (page: Page) => page.getByPlaceholder('Date (e.g. 15 Jun 1944)');
const list = (page: Page) => page.locator('[data-dropdown]');

/** The field's text is not cut off, and nothing is drawn over the field. */
async function expectWhole(field: Locator, what: string) {
    await still(field.page());
    const seen = await field.evaluate((e: HTMLInputElement) => {
        const style = getComputedStyle(e);
        const context = document.createElement('canvas').getContext('2d')!;
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const room = e.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const wraps = e.tagName === 'TEXTAREA';
        const box = e.getBoundingClientRect();
        const over = [0.05, 0.5, 0.95].map(x => document.elementFromPoint(box.left + box.width * x, box.top + box.height / 2)).filter(x => x !== e);
        const siblings = [...e.parentElement!.querySelectorAll('span')].filter(s => {
            const r = s.getBoundingClientRect();
            return r.width > 0 && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
        });
        return { cut: wraps ? e.scrollHeight > e.clientHeight + 1 : context.measureText(e.value).width > room, over: over.length + siblings.length };
    });
    expect(seen, what).toEqual({ cut: false, over: 0 });
}

/** No text in the list is cut off by its row. */
const cutRows = (rows: Locator) => rows.evaluateAll(all => all.flatMap(row => [row, ...row.querySelectorAll('*')])
    .filter(e => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible').map(e => e.textContent));

/** The part of the list that is on screen inside what scrolls, and whether it is all of it. */
const listInView = (l: Locator) => l.evaluate((e) => {
    const [a, b] = [e.getBoundingClientRect(), e.closest('[data-dropdown-scroller], [data-slot=dialog-body]')!.getBoundingClientRect()];
    return { whole: a.bottom <= b.bottom + 1 && a.top >= b.top - 1, height: a.height };
});

for (const size of WIDTHS) {
    test(`story fields show all of what is typed and picked at ${size.width} px`, async ({ page }) => {
        await fakeApi(page);
        await placesApi(page);
        await page.setViewportSize(size);
        await editStory(page);

        await page.getByPlaceholder('Story title…').fill(LONG_TITLE);
        await expectWhole(page.getByPlaceholder('Story title…'), 'title');

        await storyDate(page).fill('27 September 1926');
        await expect(page.getByText('Sorted as 1926-09-27')).toBeVisible();
        await expectWhole(storyDate(page), 'date');

        await storyPlace(page).fill('Millb');
        await expect(list(page)).toBeVisible();
        expect(await cutRows(list(page).getByRole('button'))).toEqual([]);
        await expect(list(page).getByRole('button').nth(1)).toHaveText(/Orchard County, Northern Riverland, US/);
        await list(page).getByRole('button').nth(1).click();
        await expect(storyPlace(page)).toHaveValue(PICKED);
        await expectWhole(storyPlace(page), 'place');
        await expect(page.getByText('42.50°N, 75.50°W')).toBeVisible();

        // Below md each has the page's width (less its icon)
        if (size.width < MD.width) {
            for (const field of [storyDate(page), storyPlace(page)]) {
                expect((await field.boundingBox())!.width).toBeGreaterThan(size.width - 48 - 32);
            }
        }
        await expect(page.getByTestId('page-body')).toHaveJSProperty('scrollWidth', await page.getByTestId('page-body').evaluate(e => e.clientWidth));
    });

    test(`the event editor's fields show all of what is typed and picked at ${size.width} px`, async ({ page }) => {
        await fakeApi(page);
        await placesApi(page);
        await page.setViewportSize(size);
        await openEvent(page);
        const date = dialog(page).getByPlaceholder(/15 Jun 1920/);
        await date.fill('27 September 1926');
        await expect(dialog(page).getByText('Sorted as 1926-09-27')).toBeVisible();
        await expectWhole(date, 'date');
        const place = dialog(page).getByPlaceholder('City, Country');
        await place.fill('Millb');
        await expect(list(page)).toBeVisible();
        expect(await cutRows(list(page).getByRole('button'))).toEqual([]);
        await list(page).getByRole('button').nth(1).click();
        await expect(place).toHaveValue(PICKED);
        await expectWhole(place, 'place');
    });
}

test('place suggestions on a page are in view above the footer, all of them within reach', async ({ page }) => {
    await fakeApi(page);
    await placesApi(page);
    // What a phone's keyboard leaves
    await page.setViewportSize({ width: 390, height: 440 });
    await editStory(page);
    await storyPlace(page).fill('Millb');
    await expect(list(page)).toBeVisible();
    await still(page);
    const shown = await listInView(list(page));
    expect(shown.whole).toBe(true);
    expect(shown.height).toBeGreaterThanOrEqual(90);
    await expect(storyPlace(page)).toBeInViewport({ ratio: 1 });
    for (let i = 0; i < PLACES.length; i++) await page.keyboard.press('ArrowDown');
    await expect(list(page).getByRole('button').last()).toBeInViewport({ ratio: 0.9 });
    // Escape closes the list and stays in the editor
    await page.keyboard.press('Escape');
    await expect(list(page)).toHaveCount(0);
    await expect(storyPlace(page)).toHaveValue('Millb');
});

test('a place and a title stay one line of text', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await editStory(page);
    for (const field of [storyPlace(page), page.getByPlaceholder('Story title…')]) {
        await field.fill('Mill');
        await field.press('Enter');
        await field.pressSequentially('brook');
        await expect(field).toHaveValue('Millbrook');
        await field.fill('Mill\nbrook');
        await expect(field).toHaveValue('Mill brook');
    }
});

/** What the browser reports, by itself, when something appears or scrolls under a mouse at rest. */
async function restingMouse(row: Locator) {
    await row.dispatchEvent('mouseover', { movementX: 0, movementY: 0 });
    await row.dispatchEvent('mousemove', { movementX: 0, movementY: 0 });
}

test('moving the mouse chooses a place, one that comes up under a resting mouse is not chosen', async ({ page }) => {
    await fakeApi(page);
    await placesApi(page);
    await page.setViewportSize(DESKTOP);
    await editStory(page);
    await storyPlace(page).fill('Millb');
    const rows = list(page).getByRole('button');
    await expect(rows.nth(1)).toBeVisible();
    await restingMouse(rows.nth(1));
    await storyPlace(page).press('ArrowDown');
    await expect(rows.first()).toHaveClass(/(^| )bg-accent/);
    // From another row: the first mouse event of a page has moved from nowhere
    await rows.first().hover();
    await rows.nth(1).hover();
    await expect(rows.nth(1)).toHaveClass(/(^| )bg-accent/);
});

test('typing on after a suggestion was highlighted keeps what is typed', async ({ page }) => {
    await fakeApi(page);
    // The list for the text before stays open while the next search is under way
    await page.route(url => url.pathname === '/api/places/search', async (route) => {
        if (route.request().url().includes('mill')) await new Promise((done) => setTimeout(done, 1500));
        await route.fulfill({ json: PLACES });
    });
    await page.setViewportSize(DESKTOP);
    await editStory(page);
    const place = storyPlace(page);
    const rows = list(page).getByRole('button');
    for (const how of ['keys', 'mouse']) {
        await place.fill('');
        await place.fill('Millb');
        await expect(rows.nth(1)).toBeVisible();
        if (how === 'keys') await place.press('ArrowDown');
        else { await rows.nth(1).hover(); await rows.first().hover(); }
        await expect(rows.first(), how).toHaveClass(/(^| )bg-accent/);
        await place.pressSequentially(' by the mill');
        // Longer than typing is waited for
        await page.waitForTimeout(600);
        await expect(rows.first()).toBeVisible();
        await place.press('Enter');
        await expect(place, how).toHaveValue('Millb by the mill');
    }

    await gotoPerson(page, 'Profile');
    await button(page, 'Manage Relationships').click();
    const person = dialog(page).getByPlaceholder(/^Search/);
    await person.fill('Fou');
    await expect(rows.first()).toBeVisible();
    await person.press('ArrowDown');
    await expect(rows.first()).toHaveClass(/(^| )bg-accent/);
    await person.pressSequentially('nd');
    await person.press('Enter');
    await expect(person).toHaveValue('Found');
});

test('a suggestion is not highlighted again once what was typed on is deleted', async ({ page }) => {
    await fakeApi(page);
    await placesApi(page);
    await page.setViewportSize(DESKTOP);
    await editStory(page);
    const place = storyPlace(page);
    const first = list(page).getByRole('button').first();
    await place.fill('');
    await place.fill('Millb');
    await expect(first).toBeVisible();
    await place.press('ArrowDown');
    await expect(first).toHaveClass(/(^| )bg-accent/);
    await place.press('r');
    await place.press('Backspace');
    await expect(first).toBeVisible();
    await expect(first).not.toHaveClass(/(^| )bg-accent/);
    await place.press('Enter');
    await expect(place).toHaveValue('Millb');
});

test('lines pasted into the middle of a title or place leave the cursor after them', async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(PHONE);
    await editStory(page);
    for (const field of [storyPlace(page), page.getByPlaceholder('Story title…')]) {
        const cursorTo = (at: number) => field.evaluate((e: HTMLTextAreaElement, at) => e.setSelectionRange(at, at), at);
        await field.fill('AB');
        await cursorTo(1);
        await page.keyboard.insertText('x\ny');
        await page.keyboard.type('Z');
        await expect(field).toHaveValue('Ax yZB');
        // Also when that leaves the text as it was
        await field.fill('Hello world');
        await cursorTo(6);
        await page.keyboard.insertText('\n');
        await page.keyboard.type('my ');
        await expect(field).toHaveValue('Hello my world');
        await page.keyboard.insertText('\n');
        await cursorTo(14);
        await page.keyboard.type('XYZ');
        await expect(field).toHaveValue('Hello my worldXYZ');
    }
});

test("a story's date that can't be read says so below it", async ({ page }) => {
    await fakeApi(page);
    await editStory(page);
    await storyDate(page).fill('BET 1900 AND 1905');
    await expect(page.getByText("This date can't be read", { exact: false })).toBeVisible();
    await expect(storyDate(page)).toHaveAttribute('aria-invalid', 'true');
    await storyDate(page).fill('1905');
    await expect(page.getByText("This date can't be read", { exact: false })).toHaveCount(0);
});

test("the lightbox's date and place show all of what is typed and picked", async ({ page }) => {
    await fakeApi(page);
    await placesApi(page);
    for (const size of [PHONE, DESKTOP]) {
        await page.setViewportSize(size);
        await openPersonLightbox(page);
        const details = page.getByTestId('lightbox-details');
        await details.getByRole('button', { name: /date/i }).first().click();
        const date = details.getByPlaceholder('e.g. Jun 1950');
        await date.fill('27 September 1926');
        await expect(details.getByText('Sorted as 1926-09-27')).toBeVisible();
        await expectWhole(date, `date at ${size.width}`);

        await page.reload();
        await openPersonLightbox(page);
        await details.getByRole('button', { name: /location/i }).first().click();
        const place = details.getByPlaceholder('City, Country');
        await place.fill('Millb');
        await expect(list(page)).toBeVisible();
        expect(await cutRows(list(page).getByRole('button'))).toEqual([]);
        await list(page).getByRole('button').nth(1).click();
        await expect(place).toHaveValue(PICKED);
        await expectWhole(place, `place at ${size.width}`);
    }
});

test('people offered in every picker are named in full, and the arrow keys choose one', async ({ page }) => {
    await fakeApi(page);
    for (const size of [PHONE, DESKTOP]) {
        await page.setViewportSize(size);
        await gotoPerson(page, 'Profile');
        await button(page, 'Manage Relationships').click();
        const search = dialog(page).getByPlaceholder(/^Search/);
        await search.fill('Found');
        await expect(list(page)).toContainText('Person7');
        expect(await cutRows(list(page).getByRole('button'))).toEqual([]);
        await search.press('ArrowDown');
        await search.press('ArrowDown');
        await search.press('Enter');
        await expect(search).toHaveValue(/^Found Person1/);
        await expect(list(page)).toHaveCount(0);

        await page.goto('/assets');
        await page.getByPlaceholder('Search or @mention…').fill('@Found');
        await expect(list(page)).toContainText('Person7');
        expect(await cutRows(list(page).getByRole('button'))).toEqual([]);
    }
});

test("an event's partner is only the person whose name is shown", async ({ page }) => {
    await fakeApi(page);
    await page.setViewportSize(DESKTOP);
    await gotoPerson(page);
    await button(page, 'Add Event').click();
    await dialog(page).getByRole('button', { name: /^(Birth|Event|Generic|Residence)/ }).first().click();
    await dialog(page).getByPlaceholder('Search event types...').fill('Marriage');
    await page.keyboard.press('Enter');
    const partner = dialog(page).getByPlaceholder(/^Search people/);
    const save = dialog(page).getByRole('button', { name: /^(Add|Save|Create)/ }).last();
    await partner.fill('Found');
    await list(page).getByRole('button').first().click();
    await expect(partner).toHaveValue(/^Found Person0/);
    // Other text no longer names the person picked
    await partner.fill('Someone else');
    await save.click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '"partner_id" is required' })).toBeVisible();
    await expect(dialog(page)).toBeVisible();
});

test.describe('after picking a person in the story text', () => {
    const ID = 'N_dlg-found-0';
    const editor = (page: Page) => page.locator('[contenteditable="true"]');
    const mentions = (page: Page) => page.locator('[data-mention-list]');

    async function start(page: Page, content = '') {
        const saved: Array<{ content: string; people: string[] }> = [];
        await fakePages(page);
        await page.route(url => url.pathname === `/api/stories/${STORY.id}`, (route) => {
            const story = { ...STORY, content, metadata: { ...STORY.metadata, assets: [PHOTO] } };
            if (route.request().method() !== 'PUT') return route.fulfill({ json: story });
            const data = route.request().postDataJSON();
            saved.push(data);
            return route.fulfill({ json: { ...story, content: data.content, _version: 'v2' } });
        });
        await page.goto(`/stories/${STORY.id}?mode=edit`);
        await editor(page).click();
        return saved;
    }
    /** The cursor to the start of a story of one line, which the keys don't always do at once. */
    async function toStart(page: Page) {
        await expect(async () => {
            await page.keyboard.press('Home');
            expect(await page.evaluate(() => {
                const { anchorNode, anchorOffset } = getSelection()!;
                return anchorOffset === 0 && anchorNode?.textContent;
            })).toBe('went home');
        }).toPass();
    }
    async function pick(page: Page) {
        await page.keyboard.type('@Fou');
        await expect(mentions(page)).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(mentions(page)).toHaveCount(0);
    }
    /** What was saved, whose only people are those picked (or `people`). */
    async function save(page: Page, saved: Array<{ content: string; people: string[] }>, people = [ID]) {
        await button(page, 'Save').click();
        await expect(button(page, 'Edit Story')).toBeVisible();
        expect(saved.at(-1)!.people).toEqual(people);
        return saved.at(-1)!.content.replace(/\\_/g, '_').trim();
    }

    for (const [name, typed, expected] of [
        ['a comma follows directly', ', and', `@${ID}, and`],
        ['a word gets its space', 'went', `@${ID} went`],
        ['a typed space is the only one', ' went', `@${ID} went`],
        ["'s follows directly", "'s mill", `@${ID}'s mill`],
    ] as const) {
        test(name, async ({ page }) => {
            const saved = await start(page);
            await pick(page);
            await page.keyboard.type(typed);
            expect(await save(page, saved)).toBe(expected);
        });
    }

    test('the list stays closed and Enter starts a new line', async ({ page }) => {
        const saved = await start(page);
        await pick(page);
        // Longer than the search waits
        await page.waitForTimeout(600);
        await expect(mentions(page)).toHaveCount(0);
        await page.keyboard.press('Enter');
        await page.keyboard.type('Then');
        expect(await save(page, saved)).toBe(`@${ID}\n\nThen`);
    });

    /** Pastes, or drops at the cursor. */
    const paste = (page: Page, text: string) => editor(page).evaluate(async (e, text) => {
        // The editor learns of a cursor moved with the keys a moment later
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        const data = new DataTransfer();
        data.setData('text/plain', text);
        e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
    const drop = (page: Page, text: string) => editor(page).evaluate((e, text) => {
        const data = new DataTransfer();
        data.setData('text/plain', text);
        const at = e.querySelector('[data-mention-id]')!.getBoundingClientRect();
        e.dispatchEvent(new DragEvent('drop', { dataTransfer: data, clientX: at.right + 40, clientY: at.top + at.height / 2, bubbles: true, cancelable: true }));
    }, text);

    // Text dropped from elsewhere becomes a paragraph of its own
    for (const [how, put, text, expected] of [
        ['a word pasted there gets its space', paste, 'went home', `@${ID} went home`],
        ['a comma pasted there gets none', paste, ', and', `@${ID}, and`],
        ['a word dropped there leaves the mention whole', drop, 'went home', `@${ID}\n\nwent home`],
    ] as const) {
        test(how, async ({ page }) => {
            const saved = await start(page);
            await pick(page);
            await put(page, text);
            expect(await save(page, saved)).toBe(expected);
        });
    }

    test('undo takes the pasted text and its space together', async ({ page }) => {
        const saved = await start(page);
        await pick(page);
        // Longer than edits count as one
        await page.waitForTimeout(600);
        await paste(page, 'went home');
        await expect(editor(page)).toHaveText(`@${ID} went home`);
        await page.keyboard.press('ControlOrMeta+z');
        await expect(editor(page)).toHaveText(`@${ID}`);
        expect(await save(page, saved)).toBe(`@${ID}`);
    });

    test('joining the next line, or deleting the space, keeps the mention whole', async ({ page }) => {
        const saved = await start(page);
        await pick(page);
        await page.keyboard.press('Enter');
        await page.keyboard.type('went');
        for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('Backspace');
        await expect(editor(page)).toHaveText(`@${ID} went`);
        // Backspace goes on to the mention itself, not to its space for ever
        await page.keyboard.press('Backspace');
        await expect(editor(page)).toHaveText('went');
        await page.keyboard.press('ControlOrMeta+z');
        await expect(editor(page)).toHaveText(`@${ID} went`);
        expect(await save(page, saved)).toBe(`@${ID} went`);
    });

    test('a mention pasted right before a word is not joined to it', async ({ page }) => {
        // One in the story already, and one it has never seen
        for (const id of [ID, 'N_other-person-1900-x-abcdefgh']) {
            const saved = await start(page, 'went home');
            await toStart(page);
            await paste(page, `@${id}`);
            expect(await save(page, saved, [id])).toBe(`@${id} went home`);
        }
    });

    test('a word typed at once after a mention pasted from another story gets its space', async ({ page }) => {
        const id = 'N_other-person-1900-x-abcdefgh';
        const saved = await start(page);
        await paste(page, `@${id}`);
        await page.keyboard.type('went');
        expect(await save(page, saved, [id])).toBe(`@${id} went`);
    });

    test('Delete goes on past the space after a mention', async ({ page }) => {
        const saved = await start(page);
        await pick(page);
        await page.keyboard.type(' went');
        for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft');
        // The space, which stays, and two letters
        for (let i = 0; i < 3; i++) await page.keyboard.press('Delete');
        expect(await save(page, saved)).toBe(`@${ID} nt`);
    });

    test('the resting mouse a list opens under does not choose the person', async ({ page }) => {
        const saved = await start(page);
        await page.keyboard.type('@Fou');
        const third = mentions(page).getByRole('button').nth(2);
        // Longer than the results take to settle, which starts again from the first
        await expect(third).toBeVisible();
        await page.waitForTimeout(600);
        await restingMouse(third);
        await page.keyboard.press('Enter');
        expect(await save(page, saved)).toBe(`@${ID}`);
    });

    test('another person can be mentioned right away', async ({ page }) => {
        const saved = await start(page);
        await pick(page);
        await pick(page);
        expect(await save(page, saved)).toBe(`@${ID} @${ID}`);
    });

    test('a person put right before a word is not joined to it', async ({ page }) => {
        const saved = await start(page, 'went home');
        await toStart(page);
        await pick(page);
        expect(await save(page, saved)).toBe(`@${ID} went home`);
    });
});

test('people offered on the graph are named in full', async ({ page }) => {
    await fakePages(page);
    const label = 'Wilhelmina Bartholomea Featherstonehaugh-Ravenscroft';
    await page.route(url => url.pathname === '/api/graph', route => route.fulfill({ json: { nodes: [{ id: PERSON_ID, label, sex: 'F', birthYear: 1901, deathYear: null, birthPlace: null, deathPlace: null, primaryAsset: null }], edges: [] } }));
    await page.setViewportSize(DESKTOP);
    await page.goto('/');
    for (const [field, results] of [['Focal person…', 'focal-person-list'], ['Find person…', 'find-person-results']]) {
        await page.getByPlaceholder(field).click();
        await page.getByPlaceholder(field).fill('Wil');
        await expect(page.getByTestId(results)).toBeVisible();
        expect(await cutRows(page.getByTestId(results).getByRole('button')), field).toEqual([]);
        await page.keyboard.press('Escape');
    }
});
