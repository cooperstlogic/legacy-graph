import { test, expect } from '@playwright/test';

test.describe('Person notebook', () => {
    let personId: string | undefined;

    test.beforeAll(async ({ request }) => {
        const res = await request.post('http://localhost:3000/api/people', {
            data: { names: [{ first: 'Notebook', last: 'Testperson', primary: true }], sex: 'U' },
        });
        expect(res.ok()).toBeTruthy();
        personId = (await res.json()).id;
    });

    test.afterAll(async ({ request }) => {
        if (personId) await request.delete(`http://localhost:3000/api/people/${personId}`);
    });

    test('saving right after typing keeps the latest edits', async ({ page, request }) => {
        await page.goto(`/people/${personId}`);
        await page.getByRole('tab', { name: 'Notebook' }).click();
        await page.getByRole('button', { name: 'Edit' }).click();

        const editor = page.locator('[contenteditable="true"]').first();
        await editor.click();
        await page.keyboard.type('Notes typed just before saving');
        await page.getByRole('button', { name: 'Save' }).click();

        await expect.poll(async () => {
            const res = await request.get(`http://localhost:3000/api/people/${personId}`);
            return (await res.json()).scrapbook_md as string;
        }, { timeout: 10_000 }).toContain('Notes typed just before saving');
    });

    test('switching tabs while editing leaves one editor, and Save keeps what was typed', async ({ page, request }) => {
        // MilkdownEditor used to destroy Crepe before its async create() finished, so a quick
        // unmount (tab switch, StrictMode) left an orphaned second editor that took the typing
        // while Save read the other one, saving an empty notebook.
        await page.goto(`/people/${personId}`);
        await page.getByRole('tab', { name: 'Notebook' }).click();
        await page.getByRole('button', { name: 'Edit' }).click();
        await page.getByRole('tab', { name: /Assets/ }).click();
        await page.getByRole('tab', { name: 'Notebook' }).click();

        await expect(page.locator('.milkdown-crepe-wrapper .ProseMirror[contenteditable="true"]')).toHaveCount(1);
        const editor = page.locator('[contenteditable="true"]').first();
        await editor.click();
        await page.keyboard.type('Typed after a tab switch');
        await page.getByRole('button', { name: 'Save' }).click();

        await expect.poll(async () => {
            const res = await request.get(`http://localhost:3000/api/people/${personId}`);
            return (await res.json()).scrapbook_md as string;
        }, { timeout: 10_000 }).toContain('Typed after a tab switch');
    });
});
