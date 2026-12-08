// Chromium only, one worker, traces kept outside the repository. Started through test/browser/start-stack.mjs, which
// sets the origins and the test accounts in the environment. `npm run test:browser` is not part of `npm test`.
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const out = process.env.ADMIN_BROWSER_OUT ?? join(process.env.TMPDIR ?? '/tmp', 'admin-browser-out');

export default defineConfig({
  testDir: './test/browser',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  outputDir: join(out, 'artifacts'),
  reporter: [['list'], ['json', { outputFile: join(out, 'results.json') }]],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.ADMIN_SAME_ORIGIN,
    trace: 'on-first-retry',
    // The runtime serves its own admin, so a dev proxy never hides a policy problem.
    bypassCSP: false,
    serviceWorkers: 'block',
    launchOptions: process.env.ADMIN_BROWSER_CHROMIUM ? { executablePath: process.env.ADMIN_BROWSER_CHROMIUM } : {},
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
