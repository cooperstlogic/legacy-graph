import { defineConfig } from '@playwright/test';
import path from 'path';

export default defineConfig({
    testDir: './tests/e2e',
    // Visual-snapshot harness runs under playwright.config.snapshots.ts, which
    // strips the platform suffix from baseline filenames. The perf harness runs
    // under playwright.config.perf.ts. Excluding both here keeps `npm run
    // test:e2e` focused on functional CUJ tests.
    testIgnore: /(map-snapshots|map-perf)\.spec\.ts$/,
    fullyParallel: false, // sequential — tests share backend state
    workers: 1,
    retries: 0,
    timeout: 60_000,
    use: {
        baseURL: 'http://localhost:5173',
        trace: 'on-first-retry',
    },
    // desktop runs the whole suite (responsive.test.ts sets its own 1920×1080 viewport;
    // every other test keeps the default). tablet and mobile run only the responsive
    // suite, so the rest isn't run three times. Chromium supports isMobile and hasTouch.
    projects: [
        { name: 'desktop' },
        {
            name: 'tablet',
            testMatch: /responsive\.test\.ts$/,
            use: { viewport: { width: 820, height: 1180 } },
        },
        {
            name: 'mobile',
            testMatch: /responsive\.test\.ts$/,
            use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
        },
    ],
    webServer: [
        {
            // reuseExistingServer: false ensures E2E tests never accidentally run
            // against a dev server pointing at real data. If port 3000 is already
            // occupied (e.g. the dev server is running), Playwright will throw a
            // clear error — stop the dev server before running e2e tests.
            // NOTE: setup.ts is run as a pre-script (via package.json test:e2e) so
            // the data directory is always ready before this webServer starts.
            // COMMIT_DEBOUNCE_MS: writes stay pending until something commits them
            // (Commit Now, a snapshot, shutdown), so git-history tests don't race the
            // 5 s auto-commit.
            // RATE_LIMIT_MAX: every test shares one client IP, so the whole suite would
            // share one 600-per-minute bucket and a busy minute gets 429s (rate limiting
            // has its own tests in tests/api/RateLimit.test.ts).
            command: 'DATA_DIR=./tests/fixtures/e2e-data PORT=3000 COMMIT_DEBOUNCE_MS=600000 RATE_LIMIT_MAX=100000 npm start',
            url: 'http://localhost:3000/api/system/status',
            reuseExistingServer: false,
            timeout: 90_000,
        },
        {
            // The self-hosted setup: production client build served by the backend,
            // with a login (tests/fixtures/e2e-auth-data/_meta/auth.yaml, made by
            // setup.ts). Used by self-hosted-login.test.ts.
            command: 'npm --prefix client run build && DATA_DIR=./tests/fixtures/e2e-auth-data PORT=3001 CLIENT_DIST=./client/dist npm start',
            url: 'http://localhost:3001/api/system/status',
            reuseExistingServer: false,
            timeout: 240_000,
        },
        {
            command: 'cd client && npm run dev',
            url: 'http://localhost:5173',
            reuseExistingServer: !process.env.CI,
            timeout: 30_000,
        },
    ],
});
