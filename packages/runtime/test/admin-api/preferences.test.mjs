import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/admin-api/preferences.routes.mjs';
import { newId, nowIso } from '../../src/store/normalize.mjs';
import { adminSession, boot, variable } from '../kernel/helpers.mjs';

async function withDefaultStore(h) {
  const at = nowIso();
  const tenantId = newId();
  const storeId = newId();
  await h.kernel.store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    [tenantId, 'Default', at],
  );
  await h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    [storeId, tenantId, 'Default store', at],
  );
  return { tenantId, storeId };
}

test('preferences routes declare authenticated policies and required idempotency on PUT', () => {
  assert.deepEqual(
    routes.map((route) => [`${route.method} ${route.path}`, route.policy, route.idempotency]),
    [
      ['GET /api/admin/preferences', { authenticated: true }, 'none'],
      ['PUT /api/admin/preferences', { authenticated: true }, 'required'],
    ],
  );
});

test('anonymous preferences call is 401; defaults then save and clear locale', async (t) => {
  const h = await boot(t, {
    env: { ...variable('ADMIN_DEFAULT_LOCALE', 'en') },
  });
  const admin = await adminSession(h);
  await withDefaultStore(h);
  assert.equal((await h.call('GET', '/api/admin/preferences')).status, 401);

  const initial = await (await h.call('GET', '/api/admin/preferences', { token: admin.token })).json();
  assert.deepEqual(initial, {
    locale: null,
    default_locale: 'en',
    theme: 'system',
    density: 'comfortable',
    shortcuts: true,
  });

  const saved = await (
    await h.call('PUT', '/api/admin/preferences', {
      token: admin.token,
      headers: { 'idempotency-key': 'prefs-save-hi' },
      body: { locale: 'hi', theme: 'dark', density: 'compact', shortcuts: false },
    })
  ).json();
  assert.deepEqual(saved, {
    locale: 'hi',
    default_locale: 'en',
    theme: 'dark',
    density: 'compact',
    shortcuts: false,
  });

  const cleared = await (
    await h.call('PUT', '/api/admin/preferences', {
      token: admin.token,
      headers: { 'idempotency-key': 'prefs-clear-locale' },
      body: { locale: null },
    })
  ).json();
  assert.equal(cleared.locale, null);
  assert.equal(cleared.theme, 'dark');
  assert.equal(cleared.density, 'compact');
  assert.equal(cleared.shortcuts, false);
});

test('instance default locale comes from ADMIN_DEFAULT_LOCALE', async (t) => {
  const h = await boot(t, {
    env: { ...variable('ADMIN_DEFAULT_LOCALE', 'hi') },
  });
  const admin = await adminSession(h);
  await withDefaultStore(h);
  const body = await (await h.call('GET', '/api/admin/preferences', { token: admin.token })).json();
  assert.equal(body.default_locale, 'hi');
});
