import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { adminSession, boot, newPassword, variable } from '../../runtime/test/kernel/helpers.mjs';
import { boot as shellBoot } from '../src/shell/boot.ts';
import { buildNav } from '../src/shell/nav-model.ts';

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

async function getJson(base, path, token, signal) {
  const response = await fetch(`${base}${path}`, {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
    signal,
  });
  if (!response.ok) {
    throw Object.assign(new Error(`GET ${path} answered ${response.status}`), { status: response.status });
  }
  return response.json();
}

function depsFor(base, token, clearToken = () => {}) {
  return {
    supported: ['0'],
    loadConfig: async () => ({ apiBase: base, sameOrigin: true }),
    probe: (signal) => fetch(`${base}/api/admin/probe`, { signal, credentials: 'omit' }).then((r) => r.json()),
    hasToken: () => token !== null,
    session: (signal) => getJson(base, '/api/admin/session', token, signal),
    navigation: (signal) => getJson(base, '/api/admin/navigation', token, signal),
    clearToken,
  };
}

async function signInLimited(h, admin, { email, name, policies }) {
  const role = await (
    await h.call('POST', '/api/roles', {
      token: admin.token,
      headers: { 'idempotency-key': `shell-role-${name}` },
      body: { name, description: name, policies },
    })
  ).json();
  const user = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': `shell-user-${name}` },
      body: { email, display_name: name, role_ids: [role.id] },
    })
  ).json();
  return (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email, password: user.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;
}

test('boot reaches sign-in with no token, ready with a session, and enroll with a limited session', async (t) => {
  const h = await boot(t, {});
  const base = `http://127.0.0.1:${h.kernel.address.port}`;
  const admin = await adminSession(h);

  const probe = await (await fetch(`${base}/api/admin/probe`)).json();
  assert.deepEqual(Object.keys(probe).sort(), [
    'api_version',
    'origin_allowed',
    'product',
    'setup_complete',
    'supported_versions',
  ]);

  assert.equal((await shellBoot(depsFor(base, null))).kind, 'sign-in');

  const ready = await shellBoot(depsFor(base, admin.token));
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.session.identity.email, admin.email);

  const role = await (
    await h.call('POST', '/api/roles', {
      token: admin.token,
      headers: { 'idempotency-key': 'shell-mfa-role' },
      body: { name: 'shell-mfa', description: 'needs mfa', policies: ['setting:read'] },
    })
  ).json();
  const flag = await h.call('PUT', `/api/roles/${role.id}/require-mfa`, {
    token: admin.token,
    headers: { 'idempotency-key': 'shell-mfa-flag' },
    body: { required: true },
  });
  assert.equal(flag.status, 200, await flag.clone().text());
  const created = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': 'shell-mfa-user' },
      body: {
        email: 'shell-enroll@example.test',
        display_name: 'Shell Enroll',
        role_ids: [role.id],
      },
    })
  ).json();
  const limitedToken = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email: 'shell-enroll@example.test', password: created.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;
  const enrolling = await shellBoot(depsFor(base, limitedToken));
  assert.equal(enrolling.kind, 'enroll');
  assert.equal(enrolling.session.mfa.limited, true);
});

test('the navigation of a role without audit:read has no audit entry, and the superuser has one', async (t) => {
  const h = await boot(t, {});
  const base = `http://127.0.0.1:${h.kernel.address.port}`;
  const admin = await adminSession(h);
  const ids = async (token) => {
    const result = await shellBoot(depsFor(base, token));
    assert.equal(result.kind, 'ready');
    return buildNav(result.navigation, () => true).flatMap((g) => g.items.map((i) => i.id));
  };
  const readerToken = await signInLimited(h, admin, {
    email: 'shell-reader@example.test',
    name: 'shell-reader',
    policies: ['setting:read'],
  });
  const readerIds = await ids(readerToken);
  assert.ok(readerIds.includes('core.settings'));
  assert.ok(!readerIds.includes('core.audit'), 'the server withheld the audit entry');
  assert.ok((await ids(admin.token)).includes('core.audit'));
});

test('a stale token boots to sign-in and the token is cleared', async (t) => {
  const h = await boot(t, {});
  await adminSession(h);
  const base = `http://127.0.0.1:${h.kernel.address.port}`;
  let cleared = 0;
  const result = await shellBoot({
    ...depsFor(base, 'not-a-real-token', () => {
      cleared += 1;
    }),
  });
  assert.equal(result.kind, 'sign-in');
  assert.equal(cleared, 1);
});
