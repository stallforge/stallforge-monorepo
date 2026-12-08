import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createKernelLoader } from '../../runtime/src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../../runtime/test/kernel/helpers.mjs';
import { writePlugin } from '../../runtime/test/loader/helpers.mjs';
import { createHost } from '../src/modules/host.ts';
import { loadModule, moduleUrl, startModule } from '../src/modules/loader.ts';

const fixtureRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../runtime/test/fixtures/admin-module-plugin',
);

async function bootWithModulePlugin(t, { trust = 'official', enabled = true } = {}) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const base = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
  const source = fs.readFileSync(path.join(fixtureRoot, 'index.mjs'), 'utf8');
  const written = writePlugin(imageDir, 'admin-module-plugin', {
    manifest: { ...base, name: 'admin-module-plugin' },
    source,
  });
  fs.cpSync(path.join(fixtureRoot, 'admin'), path.join(written.dir, 'admin'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name: 'admin-module-plugin',
        dir: path.join(imageDir, 'admin-module-plugin'),
        enabled,
        trust,
      },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  const h = await boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey) },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
  const session = await adminSession(h);
  return { h, ...session };
}

test('a reviewed plugin module is listed, served by hash, loaded, mounted and calls the host without ever seeing the token', async (t) => {
  const { h, token } = await bootWithModulePlugin(t);
  // Grant hello:read through the superuser session already holds all core policies; hello:read is plugin-declared.
  const role = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': 'mod-role-hello' },
      body: { name: 'hello-reader', description: 'reads hello', policies: ['hello:read'] },
    })
  ).json();
  const user = await (
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': 'mod-user-hello' },
      body: {
        email: 'hello-reader@example.test',
        display_name: 'Hello Reader',
        role_ids: [role.id],
      },
    })
  ).json();
  const memberToken = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: {
          email: 'hello-reader@example.test',
          password: user.one_time_password,
          mode: 'bearer',
        },
      })
    ).json()
  ).token;

  const nav = await (await h.call('GET', '/api/admin/navigation', { token: memberToken })).json();
  const item = nav.contributions['plugin.pages'].find((e) => e.id === 'admin-module-plugin/hello');
  assert.ok(item, 'module contribution is listed');
  assert.match(item.module.sha256, /^[0-9a-f]{64}$/);

  const served = await h.call('GET', `/api/admin/modules/admin-module-plugin/${item.module.sha256}`);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(served.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
  const source = await served.text();

  const base = `http://127.0.0.1:${h.kernel.address.port}`;
  const seen = [];
  const host = createHost({
    plugin: 'admin-module-plugin',
    locale: 'en',
    identityId: 'u1',
    permissions: ['hello:read'],
    theme: 'light',
    token: memberToken,
    apiBase: base,
    transport: (url, init) => fetch(url, init),
    t: (key) => key,
    navigate: () => undefined,
    announce: (text) => seen.push(text),
    setDirty: () => undefined,
  });
  const url = moduleUrl(base, 'admin-module-plugin', item.module.sha256);
  const loaded = await loadModule(
    { apiBase: base, plugin: 'admin-module-plugin', hash: item.module.sha256, url },
    (u) => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}#${u.length}`),
  );
  assert.equal(loaded.ok, true);
  const received = [];
  const container = {
    ownerDocument: {
      createElement: () => ({
        set textContent(value) {
          received.push(value);
        },
        remove() {},
      }),
    },
    append() {},
  };
  const running = await startModule(loaded.module, container, host);
  assert.equal(running.state, 'mounted');
  assert.deepEqual(seen, ['Hello module ready']);
  assert.equal(received.join('\n').includes(memberToken), false);
  assert.equal(JSON.stringify(host, (_k, v) => (typeof v === 'function' ? 'fn' : v)).includes(memberToken), false);
  running.unmount();
});

test('the gating matrix: an official plugin is served, a wrong hash is not, and a disabled one answers not found', async (t) => {
  const reviewed = await bootWithModulePlugin(t, { trust: 'official' });
  const nav = await (await reviewed.h.call('GET', '/api/admin/navigation', { token: reviewed.token })).json();
  // Superuser may not see hello:read contribution; fetch the module hash from the index via a successful serve probe.
  // Rebuild from a known served address by loading the fixture file hash through the public route after listing.
  const pages = nav.contributions['plugin.pages'] ?? [];
  let hash = pages.find((e) => e.id === 'admin-module-plugin/hello')?.module?.sha256;
  if (!hash) {
    // Superuser has all core policies but not plugin-declared hello:read; grant and re-fetch.
    const role = await (
      await reviewed.h.call('POST', '/api/roles', {
        token: reviewed.token,
        headers: { 'idempotency-key': 'mod-gate-role' },
        body: { name: 'hello-gate', description: 'hello', policies: ['hello:read'] },
      })
    ).json();
    await reviewed.h.call('POST', '/api/users', {
      token: reviewed.token,
      headers: { 'idempotency-key': 'mod-gate-assign' },
      body: {
        email: 'owner@example.test',
        display_name: 'Owner',
        role_ids: [role.id],
      },
    });
    // Owner is already the superuser; list with a member who holds hello:read.
    const user = await (
      await reviewed.h.call('POST', '/api/users', {
        token: reviewed.token,
        headers: { 'idempotency-key': 'mod-gate-user' },
        body: {
          email: 'gate-reader@example.test',
          display_name: 'Gate',
          role_ids: [role.id],
        },
      })
    ).json();
    const memberToken = (
      await (
        await reviewed.h.call('POST', '/api/auth/sign-in', {
          body: {
            email: 'gate-reader@example.test',
            password: user.one_time_password,
            mode: 'bearer',
          },
        })
      ).json()
    ).token;
    const again = await (await reviewed.h.call('GET', '/api/admin/navigation', { token: memberToken })).json();
    hash = again.contributions['plugin.pages'].find((e) => e.id === 'admin-module-plugin/hello').module.sha256;
  }
  assert.equal((await reviewed.h.call('GET', `/api/admin/modules/admin-module-plugin/${hash}`)).status, 200);
  assert.equal((await reviewed.h.call('GET', `/api/admin/modules/admin-module-plugin/${'0'.repeat(64)}`)).status, 404);
  await reviewed.h.kernel.loader.core.deactivate('admin-module-plugin', { reason: 'operator' });
  assert.equal((await reviewed.h.call('GET', `/api/admin/modules/admin-module-plugin/${hash}`)).status, 404);
});
