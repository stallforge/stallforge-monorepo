// Same-origin run: the runtime serves the admin. Boot, sign in, navigate, open Settings, with zero policy violations.
import { expect, test } from '@playwright/test';
import { accounts, axe, watch } from './harness.ts';

test('the admin boots, signs in and opens Settings under the strict policy', async ({ page }) => {
  // Catalog is optional in the browser fixture set; Home probes it for the welcome card and treats 404 as empty.
  const seen = await watch(page, {
    ignore: [{ url: /\/plugins\/catalog\/products(?:\?|$)/, status: 404 }],
  });
  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  const signInScan = await axe(page, { page: 'sign-in', state: 'loaded', config: 'same-origin' });

  const { owner } = accounts();
  await page.getByLabel('Email').fill(owner.email);
  await page.getByLabel('Password', { exact: true }).fill(owner.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused(); // route change moves focus to the heading
  const homeScan = await axe(page, { page: 'home', state: 'loaded', config: 'same-origin' });

  await nav.getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

  seen.expectClean();
  const count = seen.violations().length;
  console.log(`policy violation events: ${count}`);
  console.log(`axe report-only findings: sign-in ${signInScan.report.length}, home ${homeScan.report.length}`);
  expect(count).toBe(0);
});
