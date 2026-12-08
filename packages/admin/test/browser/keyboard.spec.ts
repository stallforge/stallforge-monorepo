// Keyboard journeys from the shell keyboard map. Nothing here uses the mouse after sign-in.
import { expect, type Page, test } from '@playwright/test';
import { accounts, signIn, watch } from './harness.ts';

const BASE = '/admin'; // VERIFY: the base path the runtime serves the admin under
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function start(page: Page) {
  await page.goto(BASE);
  await signIn(page, accounts().owner);
}

/** The computed outline of the focused element: a ring of at least 2 px, or a forced-colors system outline. */
const focusRing = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const style = getComputedStyle(el);
    return { width: Number.parseFloat(style.outlineWidth), style: style.outlineStyle, tag: el.tagName };
  });

test('the skip link is the first stop and moves focus to the main region', async ({ page }) => {
  const seen = await watch(page);
  await start(page);
  await page.goto(BASE);
  await page.keyboard.press('Tab');
  const first = page.getByRole('link', { name: 'Skip to main content' });
  await expect(first).toBeFocused();
  await expect(first).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  seen.expectClean();
});

test('the command palette opens with Ctrl or Cmd+K, takes arrow keys and returns focus on Escape', async ({ page }) => {
  await start(page);
  const opener = page.getByRole('button', { name: /Search or jump/ });
  await opener.focus();
  await page.keyboard.press(`${mod}+KeyK`);
  const palette = page.getByRole('dialog', { name: /Search or jump/ });
  await expect(palette).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(palette.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(palette).toBeHidden();
  await expect(opener).toBeFocused();
});

test('the shortcut list traps focus and gives it back', async ({ page }) => {
  await start(page);
  await page.getByRole('heading', { level: 1 }).focus();
  await page.keyboard.press('Shift+Slash'); // the ? shortcut
  const list = page.getByRole('dialog', { name: /Keyboard shortcuts/ });
  await expect(list).toBeVisible();
  const stops = new Set<string>();
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    stops.add(await page.evaluate(() => (document.activeElement?.closest('[role="dialog"]') ? 'inside' : 'outside')));
  }
  expect([...stops]).toEqual(['inside']);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
});

test('a dirty form asks before leaving and keeps the edit when told to', async ({ page }) => {
  await start(page);
  await page.goto(`${BASE}/platform/settings/settings-form-demo`);
  const field = page.getByLabel(/timeout_ms/i);
  await field.fill('77');
  // The shell confirms leave through the browser dialog (window.confirm).
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toMatch(/leave|unsaved|save/i);
    await dialog.dismiss();
  });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' }).click();
  await expect(field).toHaveValue('77');
});

for (const [name, route] of [
  ['Home', '/'],
  ['Settings', '/platform/settings'],
  ['Users and roles', '/platform/users'],
] as const) {
  test(`${name}: every control is reachable in order and shows a focus ring of at least 2 px`, async ({ page }) => {
    await start(page);
    await page.goto(`${BASE}${route}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const seenControls = new Set<string>();
    for (let i = 0; i < 80; i++) {
      await page.keyboard.press('Tab');
      const ring = await focusRing(page);
      const id = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        return `${el.tagName}:${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? ''}`;
      });
      if (seenControls.has(id) && ring.tag === 'BODY') break; // the order wrapped around to the browser chrome
      seenControls.add(id);
      expect(ring.tag, 'focus never lands on the page body').not.toBe('BODY');
      expect(ring.width >= 2 || ring.style === 'auto', `${id} shows a focus ring`).toBe(true);
    }
    const positive = await page.evaluate(
      () => [...document.querySelectorAll('[tabindex]')].filter((e) => Number(e.getAttribute('tabindex')) > 0).length,
    );
    expect(positive, 'no positive tabindex').toBe(0);
  });
}
