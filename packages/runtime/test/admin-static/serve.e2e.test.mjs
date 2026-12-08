import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { boot, newPassword, variable } from '../kernel/helpers.mjs';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/admin-dist');

function nonceFromCsp(header) {
  const match = /script-src 'self' 'nonce-([^']+)'/.exec(header ?? '');
  return match?.[1] ?? null;
}

function nonceFromHtml(html) {
  const match = /<script type="importmap" nonce="([^"]+)">/.exec(html ?? '');
  return match?.[1] ?? null;
}

test('fixture admin is served through the kernel with a per-response nonce CSP', async (t) => {
  const h = await boot(t, {
    env: {
      ...variable('ADMIN_DIR', fixtureDir),
      ...variable('ADMIN_SERVE', 'true'),
    },
  });
  const made = await h.call('POST', '/api/setup/admin', {
    body: {
      token: h.setupToken(),
      email: 'admin@example.test',
      password: newPassword(),
      display_name: 'Admin',
    },
  });
  assert.equal(made.status, 201, await made.clone().text());
  assert.equal(h.kernel.stage.current(), 'system');

  const first = await h.call('GET', '/admin', { headers: { accept: 'text/html' } });
  assert.equal(first.status, 200, await first.clone().text());
  assert.match(first.headers.get('content-type') ?? '', /text\/html/);
  const firstCsp = first.headers.get('content-security-policy');
  assert.ok(firstCsp?.includes("script-src 'self' 'nonce-"));
  assert.ok(firstCsp?.includes("frame-ancestors 'none'"));
  assert.equal(firstCsp?.includes('unsafe-'), false);
  const firstHtml = await first.text();
  const firstNonce = nonceFromCsp(firstCsp);
  assert.equal(firstNonce, nonceFromHtml(firstHtml));
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff');

  const second = await h.call('GET', '/admin', { headers: { accept: 'text/html' } });
  const secondCsp = second.headers.get('content-security-policy');
  const secondNonce = nonceFromCsp(secondCsp);
  assert.notEqual(secondNonce, firstNonce);

  const asset = await h.call('GET', '/admin/assets/app.3f9a1c.js');
  assert.equal(asset.status, 200, await asset.clone().text());
  assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');

  const setup = await h.call('GET', '/admin/setup', { headers: { accept: 'text/html' } });
  assert.equal(setup.status, 200, await setup.clone().text());
  const setupHtml = await setup.text();
  assert.match(setupHtml, /setup/i);
  assert.equal(setupHtml.includes('__CSP_NONCE__'), false);

  const shell = await h.call('GET', '/admin/platform/plugins', { headers: { accept: 'text/html' } });
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get('content-type') ?? '', /text\/html/);

  const missing = await h.call('GET', '/admin/assets/missing.js');
  assert.equal(missing.status, 404);
});

test('ADMIN_SERVE=false answers not_found for every /admin path', async (t) => {
  const h = await boot(t, {
    env: {
      ...variable('ADMIN_DIR', fixtureDir),
      ...variable('ADMIN_SERVE', 'false'),
    },
  });
  const made = await h.call('POST', '/api/setup/admin', {
    body: {
      token: h.setupToken(),
      email: 'off@example.test',
      password: newPassword(),
      display_name: 'Off',
    },
  });
  assert.equal(made.status, 201, await made.clone().text());
  for (const route of ['/admin', '/admin/assets/app.3f9a1c.js', '/admin/platform/plugins']) {
    const response = await h.call('GET', route);
    assert.equal(response.status, 404, route);
    const body = await response.json();
    assert.equal(body.error.code, 'not_found');
  }
  // First-run setup document under /admin/setup stays a setup route, not the static handler.
  const setup = await h.call('GET', '/admin/setup', { headers: { accept: 'text/html' } });
  assert.equal(setup.status, 200);
});
