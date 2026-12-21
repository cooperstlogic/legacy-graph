import { test, expect, type Page } from '@playwright/test';
import { AUTH_E2E_USER } from './authFixture';
import { signInAs } from './authSession';

// In-app user management on the self-hosted instance (:3001). AUTH_E2E_USER is its admin.
const BASE = 'http://localhost:3001';

async function signIn(page: Page, username: string, password: string) {
    await page.goto('/settings');
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    // The navigation's Sign out (Settings → Account has one too)
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test.describe('User management', () => {
    test.use({ baseURL: BASE });

    test('an admin adds a viewer, who can sign in, change their password, and is signed out when removed', async ({ browser }) => {
        const name = `e2e-temp-${Date.now()}`;
        const adminContext = await browser.newContext({ baseURL: BASE });
        const userContext = await browser.newContext({ baseURL: BASE });
        const admin = await adminContext.newPage();
        const user = await userContext.newPage();
        try {
            // The admin reuses the run's session; only the new user signs in through the form
            // (the login route allows 10 attempts a minute, shared by every e2e file).
            await signInAs(admin, AUTH_E2E_USER, '/settings');
            await admin.getByRole('button', { name: 'Add user' }).click();
            const dialog = admin.getByRole('dialog');
            await dialog.getByLabel('Username').fill(name);
            await dialog.getByLabel('Password', { exact: true }).fill('first long password');
            await dialog.getByLabel('Role').selectOption('viewer');
            await dialog.getByRole('button', { name: 'Add user' }).click();
            await expect(admin.getByRole('list', { name: 'Users' }).getByText(name)).toBeVisible();

            // The new user signs in at once, as a viewer, and changes their password.
            await signIn(user, name, 'first long password');
            await expect(user.getByText('Import GEDCOM')).toHaveCount(0);
            await expect(user.getByRole('heading', { name: 'Users' })).toHaveCount(0);
            await user.getByLabel('Current password').fill('first long password');
            await user.getByLabel('New password', { exact: true }).fill('second long password');
            await user.getByLabel('Repeat new password').fill('second long password');
            await user.getByRole('button', { name: 'Change password' }).click();
            await expect(user.getByText('Password changed.')).toBeVisible();
            await user.goto('/people'); // still signed in after the change
            await expect(user.getByRole('button', { name: 'Sign out' })).toBeVisible();

            // The admin promotes them; that ends their session.
            await admin.getByLabel(`Role for ${name}`).selectOption('editor');
            await expect(admin.getByText(`${name} is now an editor.`, { exact: false })).toBeVisible();
            await user.reload();
            await expect(user.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
            await signIn(user, name, 'second long password');
            await user.goto('/people');
            await expect(user.getByRole('button', { name: 'New Person' })).toBeVisible();

            // Removing them signs them out.
            await admin.getByRole('button', { name: `Remove ${name}` }).click();
            await admin.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
            await expect(admin.getByRole('list', { name: 'Users' }).getByText(name)).toHaveCount(0);
            await user.reload();
            await expect(user.getByRole('heading', { name: 'Sign in to LegacyGraph' })).toBeVisible();
        } finally {
            await adminContext.close();
            await userContext.close();
        }
    });

    test('an admin cannot demote, remove or reset themselves from the list', async ({ page }) => {
        await signInAs(page, AUTH_E2E_USER, '/settings');
        await expect(page.getByLabel(`Role for ${AUTH_E2E_USER}`)).toBeDisabled();
        await expect(page.getByRole('button', { name: `Remove ${AUTH_E2E_USER}` })).toBeDisabled();
        await expect(page.getByRole('button', { name: `Reset password for ${AUTH_E2E_USER}` })).toBeDisabled();
    });
});
