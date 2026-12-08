import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { boot, newPassword, variable } from '../../runtime/test/kernel/helpers.mjs';

const adminRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(adminRoot, 'dist');

function nonceFromCsp(header) {
  const match = /script-src 'self' 'nonce-([^']+)'/.exec(header ?? '');
  return match?.[1] ?? null;
}

function noncesFromHtml(html) {
  return [...html.matchAll(/<script\b[^>]*\bnonce="([^"]+)"/g)].map((match) => match[1]);
}

test('built admin shell is served under the strict policy with bearer sign-in', async (t) => {
  assert.ok(fs.existsSync(path.join(distDir, 'index.html')), 'dist/index.html is required; run the admin build first');
  assert.ok(fs.existsSync(path.join(distDir, 'importmap.json')), 'dist/importmap.json is required');

  const h = await boot(t, {
    env: {
      ...variable('ADMIN_DIR', distDir),
      ...variable('ADMIN_SERVE', 'true'),
    },
  });

  const email = 'shell@example.test';
  const password = newPassword();
  const made = await h.call('POST', '/api/setup/admin', {
    body: {
      token: h.setupToken(),
      email,
      password,
      display_name: 'Shell Admin',
    },
  });
  assert.equal(made.status, 201, await made.clone().text());

  const page = await h.call('GET', '/admin', { headers: { accept: 'text/html' } });
  assert.equal(page.status, 200, await page.clone().text());
  const csp = page.headers.get('content-security-policy');
  const headerNonce = nonceFromCsp(csp);
  assert.ok(headerNonce);
  assert.equal(csp?.includes('unsafe-'), false);

  const html = await page.text();
  const htmlNonces = noncesFromHtml(html);
  assert.ok(htmlNonces.length > 0);
  for (const nonce of htmlNonces) assert.equal(nonce, headerNonce);

  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)];
  for (const [, attrs] of scripts) {
    const hasSrc = /\bsrc=/.test(attrs);
    const isImportMap = /\btype\s*=\s*["']importmap["']/.test(attrs);
    assert.ok(hasSrc || isImportMap, `inline script without importmap: <script${attrs}>`);
  }

  const config = await h.call('GET', '/admin/config.json');
  assert.equal(config.status, 200);
  assert.deepEqual(await config.json(), { api_base: '', same_origin: true });

  const signedIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email, password, mode: 'bearer' },
  });
  assert.equal(signedIn.status, 200, await signedIn.clone().text());
  const signedBody = await signedIn.json();
  assert.equal(typeof signedBody.token, 'string');
  assert.equal(signedBody.identity.email, email);

  const session = await h.call('GET', '/api/auth/session', { token: signedBody.token });
  assert.equal(session.status, 200, await session.clone().text());
  const sessionBody = await session.json();
  assert.equal(sessionBody.identity.email, email);

  const importMap = JSON.parse(fs.readFileSync(path.join(distDir, 'importmap.json'), 'utf8'));
  const reactUrl = importMap.imports?.react;
  assert.equal(typeof reactUrl, 'string');
  const reactPath = reactUrl.replace(/^\/admin\//, '');
  assert.ok(fs.existsSync(path.join(distDir, reactPath)), `missing vendor file for ${reactUrl}`);

  const vendor = await h.call('GET', reactUrl.startsWith('/') ? reactUrl : `/admin/${reactPath}`);
  assert.equal(vendor.status, 200, await vendor.clone().text());
  assert.match(vendor.headers.get('cache-control') ?? '', /immutable/);

  assert.ok(importMap.imports['admin-kit'], 'the import map names admin-kit');
  const kitUrl = importMap.imports['admin-kit'];
  const kitPath = kitUrl.replace(/^\/admin\//, '');
  assert.ok(fs.existsSync(path.join(distDir, kitPath)), 'the kit file is in dist/vendor');

  const css = fs
    .readdirSync(path.join(distDir, 'assets'))
    .filter((name) => name.endsWith('.css'))
    .map((name) => fs.readFileSync(path.join(distDir, 'assets', name), 'utf8'))
    .join('');
  assert.match(css, /--ds-accent/);

  const withReact = fs
    .readdirSync(path.join(distDir, 'vendor'))
    .filter((name) => name.endsWith('.js'))
    .filter((name) =>
      fs.readFileSync(path.join(distDir, 'vendor', name), 'utf8').includes('react.transitional.element'),
    );
  assert.equal(withReact.length, 1, 'exactly one chunk holds React');
  assert.equal(/<style[\s>]/i.test(html), false);
});
