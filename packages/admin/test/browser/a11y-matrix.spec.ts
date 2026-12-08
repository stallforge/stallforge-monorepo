// Every registered page, in every state the fixture can produce, in every configuration of the matrix. Serious and
// critical findings fail the run. Moderate and minor findings are written to the report file outside the repository.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { accounts, axe, outDir, type ScanLine, signIn, totals, watch } from './harness.ts';
import { CONFIGS, EMPTY_BODIES, FRAME_VIEWPORTS, type PageSample, pageSamples, RULE_EXCEPTIONS } from './pages.ts';

const { samples, missing } = await pageSamples();
const ADMIN_BASE = '/admin'; // VERIFY: the base path the runtime serves the admin under
// Keep boot and sign-in working while page data routes are forced to fail for the error state.
const BOOT_PATHS = /\/api\/admin\/(probe|session|navigation)$|\/api\/auth\//;

test('every registered page has a sample route', () => {
  expect(missing, 'pages with no sample route (add one to SAMPLE_ROUTES in pages.ts)').toEqual([]);
});

async function applyConfig(page: Page, config: (typeof CONFIGS)[number]) {
  await page.emulateMedia({
    colorScheme: config.scheme,
    forcedColors: config.forcedColors,
    reducedMotion: config.reducedMotion,
  });
  await page.evaluate((density) => {
    delete document.documentElement.dataset.theme; // the system theme follows the emulated color scheme
    document.documentElement.dataset.density = density;
  }, config.density);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
}

async function openState(page: Page, entry: PageSample, state: PageSample['states'][number]) {
  const who = state === 'forbidden' ? accounts().reader : accounts().owner;
  if (state === 'empty') {
    const empty = EMPTY_BODIES[entry.id];
    await page.route(
      (url) => empty.path.test(url.pathname),
      (route) => route.fulfill({ status: 200, json: empty.body }),
    );
  }
  if (state === 'error') {
    // The envelope is the layer's: { error: { code, message, request_id } }. VERIFY: the page maps any 500 to the load error state.
    await page.route(
      (url) => url.pathname.startsWith('/api/') && !BOOT_PATHS.test(url.pathname),
      (route) =>
        route.fulfill({
          status: 500,
          json: {
            error: { code: 'internal_error', message: 'The server could not do that.', request_id: 'browser-test' },
          },
        }),
    );
  }
  // The runtime serves the shell at /admin (no trailing slash); /admin/ is not registered.
  await page.goto(ADMIN_BASE);
  await signIn(page, who);
  const target = entry.sample === '/' ? ADMIN_BASE : `${ADMIN_BASE}${entry.sample}`;
  await page.goto(target);
  const heading = {
    loaded: null,
    empty: null,
    error: 'We could not load',
    forbidden: 'You do not have access to this page.',
  }[state];
  if (heading !== null)
    await expect(
      page
        .getByRole('heading', { level: 1 })
        .or(page.getByRole('heading', { level: 2 }))
        .filter({ hasText: heading })
        .first(),
    ).toBeVisible();
  else await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

for (const entry of samples) {
  for (const state of entry.states) {
    test(`${entry.id} (${state}) passes the scan in every configuration`, async ({ page }) => {
      const seen = await watch(page, {
        ignore: [
          ...(state === 'error'
            ? [{ url: /\/api\//, status: 500 }]
            : state === 'forbidden'
              ? [{ url: /\/api\//, status: 403 }]
              : []),
          // Home probes catalog for the welcome card; the browser fixture set may omit that plugin.
          ...(entry.id === 'core.home' ? [{ url: /\/plugins\/catalog\/products(?:\?|$)/, status: 404 }] : []),
        ],
      });
      await openState(page, entry, state);
      for (const config of CONFIGS) {
        await applyConfig(page, config);
        await axe(page, { page: entry.id, state, config: config.id, exceptions: RULE_EXCEPTIONS });
      }
      // A forced error or a refused read logs on purpose; only the policy channel must stay empty there.
      if (state === 'loaded' || state === 'empty') seen.expectClean();
      else expect(seen.violations()).toEqual([]);
    });
  }
}

// The shell frame is also scanned at the narrow, tablet and zoomed widths of the matrix and in right-to-left.
for (const view of FRAME_VIEWPORTS) {
  test(`the shell frame passes the scan at ${view.width} CSS px`, async ({ page }) => {
    await page.setViewportSize({ width: view.width, height: view.height });
    await page.goto(ADMIN_BASE);
    await signIn(page, accounts().owner);
    await axe(page, { page: 'shell-frame', state: 'loaded', config: view.id, exceptions: RULE_EXCEPTIONS });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(wide, 'no two-dimensional scroll').toBe(false);
  });
}

test('the shell frame passes the scan in right-to-left', async ({ page }) => {
  await page.goto(ADMIN_BASE);
  await signIn(page, accounts().owner);
  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  await axe(page, { page: 'shell-frame', state: 'loaded', config: 'rtl', exceptions: RULE_EXCEPTIONS });
});

test.afterAll(() => {
  let lines: ScanLine[] = [];
  try {
    lines = readFileSync(join(outDir(), 'axe-report.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    /* no scan ran */
  }
  const sum = totals(lines);
  console.log(
    `accessibility scans: ${sum.scans} page, state and configuration combinations over ${sum.pages} pages; blocking ${sum.blocking}; report-only ${JSON.stringify(sum.impacts)}`,
  );
});
