import { test, expect } from '@playwright/test';

// Settings on a phone with long unbroken names (SPECIFICATION.md §6.2.2, "No sideways overflow
// anywhere"). The API responses are faked, so nothing has to be written or committed.

const UNBROKEN = 'x'.repeat(160);
const COMMIT = { hash: 'abc1234', fullHash: 'abc1234'.padEnd(40, '0'), message: UNBROKEN, author: 'Tester', timestamp: Date.UTC(2020, 0, 1) };

test('no unbroken name makes Settings wider than the phone', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route(url => url.pathname === '/api/system/git-status', route => route.fulfill({
        json: { branch: 'main', dirty: true, hasPending: true, pendingFiles: [`${UNBROKEN}.png`, 'Short'], lastCommit: COMMIT },
    }));
    await page.route(url => url.pathname === '/api/system/snapshots', route => route.fulfill({
        json: { snapshots: [{ name: UNBROKEN, message: UNBROKEN, timestamp: COMMIT.timestamp, taggerName: UNBROKEN, targetCommit: COMMIT }] },
    }));
    await page.goto('/settings');
    const pending = page.getByRole('list', { name: 'Pending changes' });
    await expect(pending.getByText(`${UNBROKEN}.png`)).toBeVisible();
    await expect(page.getByRole('article')).toBeVisible();
    await page.locator('#gedcom-upload').setInputFiles({ name: `${UNBROKEN}.ged`, mimeType: 'text/plain', buffer: Buffer.from('0 HEAD') });
    await expect(page.getByText(`${UNBROKEN}.ged`)).toBeVisible();

    const wide = await page.getByTestId('page-body').evaluate((body) => {
        const edge = body.getBoundingClientRect().right;
        const text = (e: Element) => [...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim());
        return {
            scrolls: body.scrollWidth - body.clientWidth,
            // Every line of text ends inside the page, unless it is cut with an ellipsis
            outside: [...body.querySelectorAll('*')].filter(e => text(e) && getComputedStyle(e).textOverflow !== 'ellipsis').filter((e) => {
                const range = document.createRange();
                range.selectNodeContents(e);
                return [...range.getClientRects()].some(r => r.right > edge);
            }).map(e => e.textContent!.slice(0, 40)),
        };
    });
    expect(wide).toEqual({ scrolls: 0, outside: [] });
});
