import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { chromium } from 'playwright';
import { skipPg, startSeededInstance } from '../../../../packages/runtime/test/support/storefront-instance.mjs';
import { assertRuleRan, describeViolations, runOptions } from './axe-config.mjs';
import { addToCart, PAGES, placeOrder, SITE, saveAccountAddress, signUp } from './pages.mjs';

const starterDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const required = process.env.PG_REQUIRED === '1';

function unavailable() {
  if (skipPg) return typeof skipPg === 'string' ? skipPg : 'PostgreSQL is not available';
  if (!process.env.PG_PLUGIN_BUNDLE) return 'PG_PLUGIN_BUNDLE is not set';
  try {
    if (!fs.existsSync(chromium.executablePath())) {
      return 'Chromium is not installed; run npx playwright install chromium';
    }
  } catch {
    return 'Chromium is not installed; run npx playwright install chromium';
  }
  return null;
}

async function startStarter(t, instance) {
  const nextBin = createRequire(import.meta.url).resolve('next/dist/bin/next');
  const tail = [];
  const child = spawn(process.execPath, [nextBin, 'start', '-p', '3100', '-H', '127.0.0.1'], {
    cwd: starterDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      STORE_API_URL: instance.apiUrl,
      STORE_PUBLISHABLE_KEY: instance.publishableKey,
      STORE_SITE_URL: SITE,
      STORE_NAME: 'Example Store',
      STORE_TAGLINE: 'Example tagline',
      STORE_CURRENCY: 'INR',
      STORE_PAYMENT_PROVIDER: 'manual',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume();
  child.stderr.on('data', (chunk) => {
    tail.push(String(chunk));
    if (tail.length > 40) tail.shift();
  });
  t.after(async () => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await once(child, 'exit');
    clearTimeout(timer);
  });
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(`${SITE}/`)).status < 500) return;
    } catch {
      // not listening yet
    }
    if (child.exitCode !== null || Date.now() > deadline) {
      throw new Error(`the starter did not start\n${tail.join('')}`);
    }
    await sleep(500);
  }
}

const notes = [];
async function analyze(page, label, { strict = false } = {}) {
  const results = await new AxeBuilder({ page }).options(runOptions()).analyze();
  assertRuleRan(results, 'target-size');
  assert.equal(results.violations.length, 0, `${label}\n${describeViolations(results)}`);
  for (const item of results.incomplete) notes.push(`${label}: incomplete ${item.id}`);
  const open = results.incomplete.filter((item) => item.id === 'target-size' || item.id === 'color-contrast');
  if (strict) {
    assert.equal(
      open.length,
      0,
      `${label}: axe could not decide ${open.map((item) => item.id).join(', ')}; a person must review it`,
    );
  }
}

test('storefront accessibility', {
  skip: required ? false : (unavailable() ?? false),
  timeout: 10 * 60_000,
}, async (t) => {
  const reason = unavailable();
  if (reason !== null && required) throw new Error(reason);

  const instance = await startSeededInstance(t, { siteOrigin: SITE });
  await startStarter(t, instance);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const seed = { ...instance, orderId: null };

  const newContext = async (options = {}) => {
    const context = await browser.newContext({ baseURL: SITE, ...options });
    context.setDefaultNavigationTimeout(15_000);
    return context;
  };

  await t.test('tracer: Home passes axe with target-size on', async () => {
    const context = await newContext();
    const page = await context.newPage();
    await page.goto('/');
    await analyze(page, 'Home');
    await context.close();
  });

  let signedInState = null;
  await t.test('setup: register, sign in, place an order through the pages', async () => {
    const context = await newContext();
    const page = await context.newPage();
    await signUp(page);
    await addToCart(page, seed.handles.mug);
    const number = await placeOrder(page);
    assert.match(number, /^ORD-/);
    await page.goto('/account/orders');
    const link = page.getByRole('link', { name: new RegExp(number) }).first();
    seed.orderId = new URL(await link.getAttribute('href'), SITE).pathname.split('/').pop();
    await page.goto(`/order/${encodeURIComponent(number)}/confirmed`);
    await analyze(page, 'Confirmation', { strict: true });
    await saveAccountAddress(page);
    signedInState = await context.storageState();
    await context.close();
  });

  const contextFor = async (needs, theme) => {
    const options = needs === 'signed-in' ? { storageState: signedInState } : {};
    const context = await newContext(options);
    await context.addCookies([{ name: 'theme', value: theme, url: SITE }]);
    if (needs === 'cart') await addToCart(await context.newPage(), seed.handles.mug);
    return context;
  };

  for (const entry of PAGES) {
    for (const theme of ['light', 'dark']) {
      await t.test(`${entry.name}, ${theme} theme`, async () => {
        const context = await contextFor(entry.needs, theme);
        const page = await context.newPage();
        const response = await page.goto(entry.path(seed));
        assert.equal(response.status(), entry.expectStatus ?? 200, entry.name);
        if (entry.prepare) await entry.prepare(page, seed);
        await analyze(page, `${entry.name} (${theme})`, { strict: entry.strict });
        await context.close();
      });
    }
  }

  await t.test('reflow at 320 pixels: no page scrolls sideways', async () => {
    for (const entry of PAGES) {
      const narrow = await newContext({
        viewport: { width: 320, height: 640 },
        ...(entry.needs === 'signed-in' ? { storageState: signedInState } : {}),
      });
      if (entry.needs === 'cart') await addToCart(await narrow.newPage(), seed.handles.mug);
      const page = await narrow.newPage();
      await page.goto(entry.path(seed));
      const [scroll, client] = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.clientWidth,
      ]);
      assert.ok(scroll <= client, `${entry.name} scrolls sideways at 320 pixels (${scroll} > ${client})`);
      await narrow.close();
    }
  });

  await t.test('no script: the core pages render and the forms degrade to plain requests', async () => {
    const context = await newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    for (const entry of PAGES.filter((item) => item.noScript && item.needs !== 'cart')) {
      await page.goto(entry.path(seed));
      assert.ok(
        (await page.getByRole('heading', { level: 1 }).count()) >= 1,
        `${entry.name} has no heading without script`,
      );
    }
    await page.goto('/shop');
    assert.ok((await page.getByText('Example Mug').count()) >= 1);
    await page
      .getByLabel(/minimum price/i)
      .first()
      .fill('500');
    await page.getByRole('button', { name: /apply/i }).first().click();
    assert.match(page.url(), /[?&]min=/);
    await page.goto(`/products/${seed.handles.mug}`);
    assert.ok(
      await page
        .getByText(/javascript|script/i)
        .first()
        .isVisible(),
      'the add to cart control says what to do without script',
    );
    await context.close();
  });

  await t.test('keyboard: skip link, visible focus and no covered control', async () => {
    const context = await newContext();
    const page = await context.newPage();
    await page.goto('/');
    await page.keyboard.press('Tab');
    assert.match(await page.evaluate(() => document.activeElement?.textContent ?? ''), /skip/i);
    await page.keyboard.press('Enter');
    assert.equal(
      await page.evaluate(() => Boolean(document.activeElement?.closest('main'))),
      true,
      'the skip link moves focus into main',
    );

    const ringProblems = [];
    for (let step = 0; step < 80; step += 1) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const style = getComputedStyle(el);
        const ring =
          (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) || style.boxShadow !== 'none';
        return { ring, label: `${el.tagName.toLowerCase()} ${(el.textContent ?? '').trim().slice(0, 30)}` };
      });
      if (info === null) break;
      if (!info.ring) ringProblems.push(info.label);
    }
    assert.deepEqual(ringProblems, [], 'every focused control shows a focus ring');
    await context.close();

    // WCAG 2.4.11: a sticky or fixed layer must not cover the focused control on the checkout page.
    const cart = await contextFor('cart', 'light');
    const checkout = await cart.newPage();
    await checkout.goto('/checkout');
    const covered = [];
    for (let step = 0; step < 120; step += 1) {
      await checkout.keyboard.press('Tab');
      const hit = await checkout.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        const ok =
          top !== null &&
          (top === el || el.contains(top) || top.contains(el) || top.closest('label')?.contains(el) === true);
        return {
          ok,
          label: `${el.tagName.toLowerCase()} ${(el.textContent ?? el.getAttribute('name') ?? '').trim().slice(0, 30)}`,
        };
      });
      if (hit === null) break;
      if (!hit.ok) covered.push(hit.label);
    }
    assert.deepEqual(covered, [], 'no focused control on the checkout page is covered');
    await cart.close();
  });

  await t.test('policy: no violation events, and the pages differ only by the nonce', async () => {
    const context = await contextFor('cart', 'light');
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.__violations = [];
      document.addEventListener('securitypolicyviolation', (event) =>
        window.__violations.push(`${event.violatedDirective} ${event.blockedURI}`),
      );
    });
    const messages = [];
    page.on('console', (message) => {
      if (['error', 'warning'].includes(message.type())) messages.push(message.text());
    });
    const headers = {};
    for (const route of ['/', '/shop', '/cart', '/checkout', '/account/sign-in']) {
      const response = await page.goto(route);
      headers[route] = response.headers()['content-security-policy'] ?? '';
      assert.deepEqual(
        await page.evaluate(() => window.__violations),
        [],
        `${route} raised a content policy violation`,
      );
    }
    assert.deepEqual(messages, [], 'no console error or warning on any checked page');
    for (const [route, policy] of Object.entries(headers)) {
      assert.notEqual(policy, '', `${route} sends a content policy`);
      assert.equal(/unsafe-inline|unsafe-eval/.test(policy), false, `${route} policy`);
    }
    const bare = (policy) => policy.replace(/'nonce-[^']+'/g, "'nonce-x'");
    assert.equal(
      bare(headers['/checkout']),
      bare(headers['/']),
      'with the manual provider the checkout policy declares no extra origin',
    );
    await context.close();
  });

  // Negative control: this proves the configuration can fail. Without it, a silently disabled rule would look like a pass.
  await t.test('negative control: two ten pixel targets two pixels apart are reported', async () => {
    const context = await newContext();
    const page = await context.newPage();
    await page.setContent(
      '<!doctype html><html lang="en"><head><title>Control</title></head><body><main>' +
        '<button style="width:10px;height:10px;padding:0;border:0;display:inline-block;margin:0 2px 0 0">a</button>' +
        '<a href="#x" style="display:inline-block;width:10px;height:10px;padding:0;border:0;overflow:hidden">b</a>' +
        '</main></body></html>',
    );
    const results = await new AxeBuilder({ page }).options(runOptions()).analyze();
    assert.equal(
      results.violations.some((violation) => violation.id === 'target-size'),
      true,
      'the target-size rule reports a ten pixel target',
    );
    await context.close();
  });

  t.after(() => {
    if (notes.length > 0) console.log(`axe incomplete results for review:\n${notes.join('\n')}`);
  });
});
