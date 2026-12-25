import { test, expect } from '@playwright/test';

// Settings with long unbroken names (SPECIFICATION.md §6.2.2, "No sideways overflow
// anywhere"). The API responses are faked, so nothing has to be written or committed.

const UNBROKEN = 'x'.repeat(160);
const COMMIT = { hash: 'abc1234', fullHash: 'abc1234'.padEnd(40, '0'), message: UNBROKEN, author: UNBROKEN, email: 'tester@example.com', filesChanged: 1, timestamp: Date.UTC(2020, 0, 1) };

for (const [name, width] of [['phone', 390], ['tablet', 820], ['desktop', 1440]] as const) test(`no unbroken name makes Settings wider than the page (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.route(url => url.pathname === '/api/system/git-log', route => route.fulfill({
        json: { commits: [COMMIT], totalCount: 1, offset: 0, limit: 20 },
    }));
    await page.route(url => url.pathname === '/api/system/git-status', route => route.fulfill({
        json: { branch: 'main', dirty: true, hasPending: true, pendingFiles: [`${UNBROKEN}.png`, 'Short'], lastCommit: COMMIT },
    }));
    await page.route(url => url.pathname === '/api/system/snapshots', route => route.fulfill({
        json: { snapshots: [{ name: UNBROKEN, message: UNBROKEN, timestamp: COMMIT.timestamp, taggerName: UNBROKEN, targetCommit: COMMIT }] },
    }));
    await page.goto('/settings');
    await expect(page.getByRole('region', { name: 'History Log' }).getByRole('listitem')).toBeVisible();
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
