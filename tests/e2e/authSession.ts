// Signed-in sessions on the self-hosted e2e instance (:3001), shared by every test file.
// The login route allows 10 attempts a minute per IP, and the e2e files run in one worker,
// so each fixture user signs in once per run and later tests reuse that cookie.
import { expect, type Page } from '@playwright/test';
import { AUTH_E2E_PASSWORD } from './authFixture';

export const AUTH_BASE = 'http://localhost:3001';

const sessionCookies = new Map<string, { name: string; value: string; url: string }>();

/** Sign in a fixture user (password AUTH_E2E_PASSWORD) through the API, once per run, and open `path`. */
export async function signInAs(page: Page, username: string, path = '/people') {
    let cookie = sessionCookies.get(username);
    if (!cookie) {
        const res = await page.request.post(`${AUTH_BASE}/api/auth/login`, { data: { username, password: AUTH_E2E_PASSWORD } });
        expect(res.status()).toBe(200);
        const token = /token=([^;]+)/.exec(res.headers()['set-cookie'] ?? '')?.[1];
        expect(token).toBeTruthy();
        cookie = { name: 'token', value: token!, url: AUTH_BASE };
        sessionCookies.set(username, cookie);
    }
    await page.context().addCookies([cookie]);
    await page.goto(path);
    // The navigation's Sign out (Settings → Account has one too). Signed-in tests run at
    // widths where the navigation is a rail, not the phone's drawer.
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Sign out' })).toBeVisible();
}
