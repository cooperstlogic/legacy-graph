import { test, expect, type Page } from '@playwright/test';
import { AUTH_E2E_USER, AUTH_E2E_EDITOR, AUTH_E2E_VIEWER } from './authFixture';
import { AUTH_BASE, signInAs } from './authSession';

// Command Palette commands (SPECIFICATION.md §6.4) on the self-hosted instance (:3001), for each
// signed-in role: which commands each role sees, filtering by the typed query, and running them.
// Export GEDCOM is run from the palette in gedcom-export.test.ts.

const EDITOR_COMMANDS = ['Create Person', 'Import GEDCOM', 'Create Snapshot'];
const ADMIN_COMMANDS = ['Force Rebuild'];
const EVERYONE = ['Export GEDCOM', 'Switch Theme', 'View Map', 'View Assets'];

/** Open the palette with "/" and return its Actions group. */
async function openPalette(page: Page) {
    await page.keyboard.press('/');
    const actions = page.getByRole('group', { name: 'Actions' });
    await expect(actions).toBeVisible();
    return actions;
}

async function expectCommands(page: Page, shown: string[], hidden: string[]) {
    const actions = await openPalette(page);
    for (const name of shown) await expect(actions.getByRole('option', { name, exact: true })).toBeVisible();
    for (const name of hidden) await expect(page.getByRole('option', { name, exact: true })).toHaveCount(0);
    return actions;
}

test.describe('Command Palette commands', () => {
    test.use({ baseURL: AUTH_BASE });

    test.describe('viewer', () => {
        test('sees no editor or admin command, and switches the theme', async ({ page }) => {
            await signInAs(page, AUTH_E2E_VIEWER, '/people');
            const actions = await expectCommands(page, EVERYONE, [...EDITOR_COMMANDS, ...ADMIN_COMMANDS]);

            const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
            await actions.getByRole('option', { name: 'Switch Theme' }).click();
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!dark);
        });

        test('filters commands by the typed query, and opens Assets', async ({ page }) => {
            await signInAs(page, AUTH_E2E_VIEWER, '/people');
            await openPalette(page);
            await page.keyboard.type('photos');
            const actions = page.getByRole('group', { name: 'Actions' });
            await expect(actions.getByRole('option')).toHaveText(['View Assets']);

            await page.getByRole('combobox').fill('gedcom');
            await expect(actions.getByRole('option')).toHaveText(['Export GEDCOM']);   // not Import: editors only

            await page.getByRole('combobox').fill('assets');
            await actions.getByRole('option', { name: 'View Assets' }).click();
            await expect(page).toHaveURL(/\/assets$/);
        });
    });

    test.describe('editor', () => {
        test('sees editor commands but not Force Rebuild', async ({ page }) => {
            await signInAs(page, AUTH_E2E_EDITOR, '/people');
            await expectCommands(page, [...EDITOR_COMMANDS, ...EVERYONE], ADMIN_COMMANDS);
        });

        test('Import GEDCOM goes to Settings → Data', async ({ page }) => {
            await signInAs(page, AUTH_E2E_EDITOR, '/people');
            const actions = await openPalette(page);
            await actions.getByRole('option', { name: 'Import GEDCOM' }).click();
            await expect(page).toHaveURL(/\/settings#data$/);
            const heading = page.getByRole('heading', { name: 'Import GEDCOM' });
            await expect(heading).toBeInViewport();

            // Scrolled away and run again on the same URL: it scrolls back to Data
            await page.getByRole('heading', { name: 'Appearance' }).scrollIntoViewIfNeeded();
            await expect(heading).not.toBeInViewport();
            await (await openPalette(page)).getByRole('option', { name: 'Import GEDCOM' }).click();
            await expect(page).toHaveURL(/\/settings#data$/);
            await expect(heading).toBeInViewport();
        });

        test('Enter typed before the search settles runs no command', async ({ page }) => {
            await signInAs(page, AUTH_E2E_EDITOR, '/people');
            await openPalette(page);
            await page.keyboard.type('add');
            await page.keyboard.press('Enter');
            // Once the search has answered, Create Person is offered, but it did not run
            const actions = page.getByRole('group', { name: 'Actions' });
            await expect(actions.getByRole('option', { name: 'Create Person' })).toBeVisible();
            await expect(page.getByRole('dialog', { name: 'Create Person' })).toHaveCount(0);
            await expect(page.getByRole('combobox')).toHaveValue('add');
        });

        test('a dialog queued by a command is dropped when the palette is reopened during its exit', async ({ page }) => {
            await signInAs(page, AUTH_E2E_EDITOR, '/people');
            const actions = await openPalette(page);
            await page.getByRole('combobox').fill('create person');
            await expect(actions.getByRole('option')).toHaveText(['Create Person']);
            // Select it and reopen the palette in the same task, while the palette is still closing
            await page.evaluate(() => {
                const input = document.querySelector<HTMLInputElement>('[cmdk-input]')!;
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                document.querySelector<HTMLButtonElement>('button[aria-label="Search"]')!.click();
            });
            await expect(page.getByRole('group', { name: 'Actions' })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
            await page.waitForTimeout(500);   // a stale queued dialog would open after the close animation
            await expect(page.getByRole('dialog')).toHaveCount(0);
        });

        test('Create Person and Create Snapshot open their dialogs', async ({ page }) => {
            await signInAs(page, AUTH_E2E_EDITOR, '/people');
            let actions = await openPalette(page);
            await actions.getByRole('option', { name: 'Create Person' }).click();
            await expect(page.getByRole('dialog', { name: 'Create Person' })).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);

            actions = await openPalette(page);
            await actions.getByRole('option', { name: 'Create Snapshot' }).click();
            const dialog = page.getByRole('dialog', { name: 'New Snapshot' });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole('textbox').first()).toBeEmpty();
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog')).toHaveCount(0);
        });
    });

    test.describe('admin', () => {
        test('Force Rebuild asks first, then rebuilds', async ({ page }) => {
            await signInAs(page, AUTH_E2E_USER, '/people');
            const actions = await expectCommands(page, [...EDITOR_COMMANDS, ...ADMIN_COMMANDS, ...EVERYONE], []);

            const posts: string[] = [];
            page.on('request', (r) => {
                if (r.url().endsWith('/api/system/rebuild') && r.method() === 'POST') posts.push(r.url());
            });
            const confirm = page.getByRole('alertdialog', { name: 'Rebuild the graph from the data files?' });

            // Cancel does nothing
            await actions.getByRole('option', { name: 'Force Rebuild' }).click();
            await expect(confirm).toBeVisible();
            await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
            await confirm.getByRole('button', { name: 'Cancel' }).click();
            await expect(confirm).toHaveCount(0);
            await page.waitForTimeout(300);
            expect(posts).toHaveLength(0);

            // Rebuild sends one POST and reports when the graph has been rebuilt
            await (await openPalette(page)).getByRole('option', { name: 'Force Rebuild' }).click();
            await expect(confirm).toBeVisible();
            const [response] = await Promise.all([
                page.waitForResponse(r => r.url().endsWith('/api/system/rebuild') && r.request().method() === 'POST'),
                confirm.getByRole('button', { name: 'Rebuild', exact: true }).click(),
            ]);
            expect(response.ok()).toBe(true);
            await expect(page.getByText('Graph rebuilt')).toBeVisible();
            expect(posts).toHaveLength(1);

            // Leave the instance ready for the next test
            await expect.poll(async () => {
                const res = await page.request.get(`${AUTH_BASE}/api/system/status`);
                return res.ok() ? (await res.json()).hydrationState : res.status();
            }, { timeout: 30_000 }).toBe('ready');
        });
    });
});
