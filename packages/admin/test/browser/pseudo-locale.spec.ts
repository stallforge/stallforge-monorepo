// The pseudo-locale proves no chrome text bypasses the translation function and that 40 percent longer text does not clip.
import { expect, type Page, test } from '@playwright/test';
import { pseudoLocalize } from '../../src/i18n/pseudo.ts';
import { accounts, signIn } from './harness.ts';
import { pageSamples } from './pages.ts';

const BASE = '/admin'; // VERIFY: the base path the runtime serves the admin under
const { samples } = await pageSamples();

/**
 * The production build offers no locale switch (the preference appears in development builds only), so the run replaces
 * every string of the packs with its pseudo-locale form on the way in. VERIFY: the locale file path in the build output.
 */
async function pseudoLocalizePacks(page: Page) {
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return pseudoLocalize(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object')
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    return node;
  };
  // Core packs are files of the build: every value is text. Plugin packs come from the translations route inside `strings`.
  await page.route(/\/locales\/[^/]+\/[^/]+\.json(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: walk(await response.json()) });
  });
  await page.route(/\/api\/admin\/translations\/[^?]+(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, strings: walk(body.strings) } });
  });
}

/** Text of headings, navigation, buttons, labels and column headers. Data cells are not collected. */
const chromeText = (page: Page) =>
  page.evaluate(() => {
    const selector = 'h1,h2,h3,nav a,nav button,button,label,th,[role="tab"],[role="menuitem"]';
    const out: { tag: string; text: string }[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (el.closest('[data-user-content]')) continue; // VERIFY: the attribute the shell puts on data supplied by users and plugins
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
      if (text !== '') out.push({ tag: el.tagName, text });
    }
    return out;
  });

test('the pseudo-locale helper itself marks and grows text', () => {
  const out = pseudoLocalize('Save changes');
  expect(out.startsWith('[') && out.endsWith(']')).toBe(true);
  expect(out.length).toBeGreaterThanOrEqual(Math.ceil('Save changes'.length * 1.4));
});

for (const entry of samples) {
  test(`${entry.id}: chrome text is translated and nothing clips`, async ({ page }) => {
    await pseudoLocalizePacks(page);
    await page.goto(BASE);
    await signIn(page, accounts().owner);
    await page.goto(`${BASE}${entry.sample}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const strays = (await chromeText(page)).filter((item) => !item.text.startsWith('['));
    expect(strays, 'chrome text that did not pass through the translation function').toEqual([]);
    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('button,a,label,th,[role="tab"]')]
        .filter(
          (el) =>
            el.offsetParent !== null &&
            el.scrollWidth > el.clientWidth + 1 &&
            getComputedStyle(el).overflowX !== 'visible',
        )
        .map((el) => el.textContent?.trim().slice(0, 40) ?? ''),
    );
    expect(clipped, 'controls whose text is cut off at 1280 px').toEqual([]);
    await page.setViewportSize({ width: 360, height: 740 });
    const scrolls = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(scrolls, 'no horizontal page scroll at 360 px').toBe(false);
  });
}
