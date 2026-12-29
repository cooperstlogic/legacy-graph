// A marriage entered on one person's page is on both, and says how it stands
// (SPECIFICATION.md §5.5 Couple events, §6.5.2–§6.5.6). Real backend, invented people.
import fs from 'fs/promises';
import path from 'path';
import { test, expect, type Page } from '@playwright/test';

const API = 'http://localhost:3000/api';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let ids: string[] = [];
let [ada, bram] = ['', ''];

const dialog = (page: Page) => page.getByRole('dialog');
const spouse = (page: Page) => page.getByTestId('spouse');
const partner = (page: Page) => dialog(page).getByPlaceholder(/^Search people/);
const open = async (page: Page, id: string, name: string) => {
    await page.goto(`/people/${id}`);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
};
const pickType = async (page: Page, type: string) => {
    await dialog(page).getByRole('button', { name: 'Birth' }).click();
    await dialog(page).getByPlaceholder('Search event types...').fill(type);
    await page.keyboard.press('Enter');
};

test.beforeEach(async ({ request }) => {
    const create = async (first: string) => (await (await request.post(`${API}/people`, {
        data: { names: [{ first, last: 'Couplesworth', primary: true }], sex: 'U' },
    })).json()).id as string;
    ids = [ada, bram] = [await create('Ada'), await create('Bram')];
});
test.afterEach(async ({ request }) => {
    for (const id of ids) await request.delete(`${API}/people/${id}`);
});

test('a marriage added on one page is on both, and a divorce ends it on both', async ({ page }) => {
    await open(page, ada, 'Ada Couplesworth');
    await page.getByRole('button', { name: 'Add Event' }).click();
    await pickType(page, 'Marriage');
    await partner(page).fill('Bram Couples');
    await page.locator('[data-dropdown]').getByRole('button', { name: /Bram Couplesworth/ }).click();
    await expect(dialog(page).getByText('Also saved on Bram Couplesworth’s page.')).toBeVisible();
    await dialog(page).getByPlaceholder(/^e\.g\. 15 Jun 1920/).fill('1900');
    await dialog(page).getByRole('button', { name: 'Add Event' }).click();
    await expect(spouse(page)).toContainText('Married 1900');
    await expect(page.getByTestId('event-partner')).toHaveText('Bram Couplesworth');

    // The partner's page, reached without a reload
    await spouse(page).getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Bram Couplesworth' })).toBeVisible();
    await expect(spouse(page)).toContainText('Ada Couplesworth');
    await expect(spouse(page)).toContainText('Married 1900');

    // A new divorce starts with the current spouse
    await page.getByRole('button', { name: 'Add Event' }).click();
    await pickType(page, 'Divorce');
    await expect(partner(page)).toHaveValue('Ada Couplesworth');
    await dialog(page).getByPlaceholder(/^e\.g\. 15 Jun 1920/).fill('1910');
    await dialog(page).getByRole('button', { name: 'Add Event' }).click();
    await expect(spouse(page)).toContainText('Divorced · married 1900');
    await spouse(page).getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Couplesworth' })).toBeVisible();
    await expect(spouse(page)).toContainText('Divorced · married 1900');
});

test('a death makes the partner widowed on their page at once', async ({ page, request }) => {
    await request.put(`${API}/people/${ada}`, { data: { events: [{ type: 'marriage', partner_id: bram, date: '1900', sort_date: '1900-01-01' }] } });
    await open(page, ada, 'Ada Couplesworth');
    await expect(spouse(page)).toContainText('Married 1900');
    await spouse(page).getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Bram Couplesworth' })).toBeVisible();
    await page.getByRole('button', { name: 'Add Event' }).click();
    await pickType(page, 'Death');
    await dialog(page).getByPlaceholder(/^e\.g\. 15 Jun 1920/).fill('1950');
    await dialog(page).getByRole('button', { name: 'Add Event' }).click();
    await expect(spouse(page)).toContainText('Widowed · married 1900');
    await spouse(page).getByRole('link').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Ada Couplesworth' })).toBeVisible();
    await expect(spouse(page)).toContainText('Widowed · married 1900');
});

test('editing a marriage shows its partner, and other text picks nobody', async ({ page, request }) => {
    await request.put(`${API}/people/${ada}`, { data: { events: [{ type: 'marriage', partner_id: bram, date: '1900', sort_date: '1900-01-01' }] } });
    await open(page, ada, 'Ada Couplesworth');
    await page.getByRole('button', { name: /^Marriage/ }).click();
    await expect(partner(page)).toHaveValue('Bram Couplesworth');
    await partner(page).fill('Somebody');
    await dialog(page).getByRole('button', { name: /^(Save|Update)/ }).click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '"partner_id" is required' })).toBeVisible();
    await expect(partner(page)).toHaveValue('Somebody');
});

test('removing a spouse removes every marriage and divorce with them, from both', async ({ page, request }) => {
    await request.put(`${API}/people/${ada}`, { data: { events: [
        { type: 'marriage', partner_id: bram, date: '1900', sort_date: '1900-01-01' },
        { type: 'divorce', partner_id: bram, date: '1910', sort_date: '1910-01-01' },
    ] } });
    await open(page, bram, 'Bram Couplesworth');
    await page.getByRole('button', { name: 'Manage Relationships' }).click();
    await dialog(page).getByRole('tab', { name: /Spouses/ }).click();
    await dialog(page).getByRole('button', { name: 'Remove spouse' }).click();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Spouse removed.' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(spouse(page)).toHaveCount(0);
    for (const id of [ada, bram]) {
        expect((await (await request.get(`${API}/people/${id}`)).json()).events).toEqual([]);
    }
});

for (const change of ['upload', 'remove'] as const) {
    test(`a photo ${change} in the open editor keeps what only the partner's copy said on the next save`, async ({ page, request }) => {
        const upload = async (name: string) => (await (await request.put(`${API}/people/${ada}/media`, {
            multipart: { file: { name, mimeType: 'image/png', buffer: PNG } },
        })).json()).filename as string;
        const old = await upload('couple-old.png');
        await request.put(`${API}/people/${ada}`, { data: { events: [
            { id: 'wed', type: 'marriage', partner_id: bram, date: '1900', sort_date: '1900-01-01', description: 'Her note', assets: [old] },
        ] } });
        // The copies differ, as in files from before they were kept in step
        const file = path.resolve('tests/fixtures/e2e-data/people', `${bram}.yaml`);
        const before = await fs.readFile(file, 'utf8');
        const after = before.replace('description: Her note', 'description: His note\n    site_name: Chapel');
        expect(after).not.toBe(before);
        await fs.writeFile(file, after);

        await open(page, ada, 'Ada Couplesworth');
        await page.getByRole('button', { name: /^Marriage/ }).click();
        const description = page.getByPlaceholder('Optional notes...');
        await expect(description).toHaveValue('Her note');
        if (change === 'upload') {
            await dialog(page).locator('input[type=file]').setInputFiles({ name: 'couple-new.png', mimeType: 'image/png', buffer: PNG });
        } else {
            await dialog(page).getByRole('button', { name: old }).first().click();
            await page.getByRole('button', { name: /^Delete asset/ }).click();
            await page.getByRole('button', { name: 'Remove from event' }).click();
        }
        await expect(description).toHaveValue('Her note\n\nHis note');
        await dialog(page).getByRole('button', { name: 'Update' }).click();
        await expect(dialog(page)).toHaveCount(0);
        for (const id of [ada, bram]) {
            const [event] = (await (await request.get(`${API}/people/${id}`)).json()).events;
            expect(event).toMatchObject({ description: 'Her note\n\nHis note', site_name: 'Chapel' });
            expect(event.assets).toHaveLength(change === 'upload' ? 2 : 0);
        }
    });
}
