import { test, expect, type Page, type Download } from '@playwright/test';
import * as fs from 'fs/promises';
import { AUTH_E2E_VIEWER } from './authFixture';
import { signInAs } from './authSession';

// GEDCOM export (SPECIFICATION.md §5.3, §6.8.2) on the self-hosted instance (:3001), as a
// viewer: the lowest role that may export.
const BASE = 'http://localhost:3001';

async function savedText(download: Download): Promise<string> {
    const file = await download.path();
    return fs.readFile(file, 'utf8');
}

function expectGedcomOfFixture(text: string) {
    expect(text.startsWith('0 HEAD')).toBe(true);
    expect(text).toContain('1 NAME Graph /Parent/');
    expect(text.trimEnd().endsWith('0 TRLR')).toBe(true);
}

async function openSettings(page: Page) {
    await signInAs(page, AUTH_E2E_VIEWER, '/settings');
    await expect(page.getByRole('heading', { name: 'Export GEDCOM' })).toBeVisible();
}

test.describe('GEDCOM export', () => {
    test.use({ baseURL: BASE });

    test('a viewer downloads the tree from Settings', async ({ page }) => {
        await openSettings(page);
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            page.getByRole('button', { name: 'Download GEDCOM' }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/^legacy-graph-\d{4}-\d{2}-\d{2}\.ged$/);
        expectGedcomOfFixture(await savedText(download));
        await expect(page.getByText('GEDCOM exported')).toBeVisible();
    });

    test('the Command Palette exports too', async ({ page }) => {
        await signInAs(page, AUTH_E2E_VIEWER, '/people');
        await page.keyboard.press('/');
        const action = page.getByRole('option', { name: 'Export GEDCOM' });
        await expect(action).toBeVisible();
        const [download] = await Promise.all([page.waitForEvent('download'), action.click()]);
        expectGedcomOfFixture(await savedText(download));
    });
});
