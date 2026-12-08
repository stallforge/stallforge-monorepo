// The admin is served from one origin and the API from another. The token is a bearer token; no cookie carries the session.
import { expect, test } from '@playwright/test';
import { accounts, axe, origins, signIn, watch } from './harness.ts';

test.use({ baseURL: undefined });

test('connected: sign in with a bearer token, save a setting, load a module from the API origin and unload it', async ({
  page,
  context,
}) => {
  const o = origins();
  const seen = await watch(page);
  const cookies: string[] = [];
  page.on('request', (request) => {
    const cookie = request.headers().cookie;
    if (request.url().startsWith(o.api) && cookie) cookies.push(request.url());
  });
  const saved: { auth?: string; origin?: string } = {};
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().includes('/api/admin/settings-form/')) {
      saved.auth = request.headers().authorization;
      saved.origin = request.headers().origin;
    }
  });

  await page.goto(`${o.cross}/admin`);
  await signIn(page, accounts().owner);
  await axe(page, { page: 'home', state: 'loaded', config: 'cross-origin' });

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  await page.goto(`${o.cross}/admin/platform/settings/settings-form-demo`);
  // Fixture field label falls back to the translation key when the pack has no title.
  const field = page.getByLabel(/timeout_ms/i);
  await field.fill('42');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Settings saved.' })).toBeVisible();
  expect(saved.auth ?? '').toMatch(/^Bearer /);
  expect(saved.origin).toBe(o.cross);

  // A tier 3 module is a script from the API origin; leaving the route unmounts it.
  await page.goto(`${o.cross}/admin/modules/admin-module-plugin/hello`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' }).click();
  await expect(page.locator('section[aria-label]')).toHaveCount(0);

  expect(cookies, 'no request to the API origin carried a cookie').toEqual([]);
  expect((await context.cookies()).filter((c) => o.api.includes(c.domain.replace(/^\./, '')))).toEqual([]);
  seen.expectClean();
});

test('origin not allowed: the connection state shows the address to add and no sign-in form', async ({ page }) => {
  const o = origins();
  const seen = await watch(page);
  await page.goto(`${o.blocked}/admin`);
  await expect(page.getByRole('heading', { level: 1, name: 'This admin address is not allowed.' })).toBeVisible();
  await expect(page.getByText(o.blocked)).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copy origin' })).toBeVisible();
  await axe(page, { page: 'connection-origin', state: 'loaded', config: 'cross-origin' });
  // The browser logs a blocked cross-origin read as a console error; only the policy channel must stay empty.
  expect(seen.violations()).toEqual([]);
});

test('wrong server: an address that is not this product reads as unreachable and offers no sign-in', async ({
  page,
}) => {
  const o = origins();
  const seen = await watch(page);
  await page.goto(`${o.wrong}/admin`);
  await expect(page.getByRole('heading', { level: 1, name: 'We cannot reach the API.' })).toBeVisible();
  await expect(page.getByLabel('Email')).toHaveCount(0);
  await axe(page, { page: 'connection-unreachable', state: 'loaded', config: 'cross-origin' });
  expect(seen.violations()).toEqual([]);
});
