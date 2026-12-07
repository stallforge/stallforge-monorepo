import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createSqliteDataBackend } from '../../src/data/sqlite-backend.mjs';
import { createHostAreas } from '../../src/host/index.mjs';
import { createSettingsRoutes } from '../../src/http/settings.routes.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { resolveKeyring } from '../../src/secrets/keyring.mjs';
import { createVault } from '../../src/secrets/vault.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { addSuperuser, makeRbac, seedRows } from '../rbac/helpers.mjs';
import { call, makeLayer } from './helpers.mjs';

const NEEDLE = 'needle-7f3a91c2-secret';
const MANIFEST = {
  name: 'pay',
  capabilities: ['settings:read'],
  settings: [
    { key: 'mode', type: 'enum', values: ['test', 'live'], default: 'test' },
    { key: 'label', type: 'string' },
    { key: 'retries', type: 'number' },
    { key: 'api_secret', type: 'secret', label: 'API secret' },
  ],
};

async function seedDefaultStore(store, { tenantId = 't1', storeId = 's1' } = {}) {
  await store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    [tenantId, 'Default', '2030-01-01T00:00:00.000Z'],
  );
  await store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    [storeId, tenantId, 'Default store', '2030-01-01T00:00:00.000Z'],
  );
  return { tenantId, storeId };
}

async function openSettings(t, { masterKey } = {}) {
  const harness = await makeRbac();
  t.after(() => harness.close());
  const { tenantId, storeId } = await seedDefaultStore(harness.store);
  await harness.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, 'active', ?)`,
    ['s2', tenantId, 'Other', '2030-01-01T00:00:00.000Z'],
  );

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-routes-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const keyText = masterKey === null ? null : (masterKey ?? `k1:${crypto.randomBytes(32).toString('base64')}`);
  const keyring = resolveKeyring({
    masterKey: keyText,
    dataDir,
    firstInstall: false,
  });
  const vault = createVault({ keyring });
  const audit = createAudit({ store: harness.store });
  const settings = createSettings({ audit, vault });
  const backend = createSqliteDataBackend({ store: harness.store });
  /** @type {{ tenant: string | null, store: string | null }} */
  let current = { tenant: tenantId, store: storeId };
  const host = createHostAreas({
    store: harness.store,
    audit,
    vault,
    settings,
    backend,
    loader: {
      call: async () => null,
      manifestOf: (name) => (name === 'pay' ? MANIFEST : null),
      isActive: () => true,
      claimants: () => [],
    },
    log: silentLogger,
    scope: () => ({ ...current }),
  });
  t.after(() => host.close());

  const root = await addSuperuser(harness, 'Owner');
  const staff = new Map([['root', { id: root.id, type: 'staff', superuser: true }]]);
  const seeded = { ...harness, resolver: harness.rbac.resolver };
  const reader = await seedRows(seeded, { policies: ['setting:read'] });
  staff.set('reader', { id: reader.actorId, type: 'staff' });
  const writerS2 = await seedRows(seeded, { policies: ['setting:write'], tenantId, storeId: 's2' });
  staff.set('writer-s2', { id: writerS2.actorId, type: 'staff' });

  const authenticate = harness.rbac.withPermissions(async (input) => staff.get(input.headers['x-actor']) ?? null);
  const routes = createSettingsRoutes(() => ({
    store: harness.store,
    settings,
    host,
    vault,
    manifestOf: (name) => (name === 'pay' ? MANIFEST : null),
  }));
  const { layer, log } = makeLayer(routes, {
    authorize: harness.rbac.authorize,
    authenticate,
  });
  const asRoot = {
    'x-actor': 'root',
    'idempotency-key': `ik-${Math.random().toString(36).slice(2)}`,
  };
  return {
    harness,
    layer,
    log,
    asRoot,
    host,
    settings,
    vault,
    store: harness.store,
    tenantId,
    storeId,
    setScope: (next) => {
      current = next;
    },
  };
}

test('tracer: set a plugin setting over HTTP and the plugin reads it', async (t) => {
  const { layer, asRoot, host, setScope, storeId, tenantId } = await openSettings(t);
  const put = await call(layer, 'PUT', '/api/settings/pay/mode', {
    headers: asRoot,
    body: { value: 'live' },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.level, 'store');

  const listed = await call(layer, 'GET', '/api/settings/pay', { headers: { 'x-actor': 'root' } });
  assert.equal(listed.status, 200);
  const mode = listed.json.settings.find((row) => row.key === 'mode');
  assert.equal(mode.source, 'store');
  assert.equal(mode.value, 'live');

  setScope({ tenant: tenantId, store: storeId });
  assert.equal(await host.invoke('pay', 'settings.get', ['mode']), 'live');
});

test('a tenant-level setting is visible to a store that has no own value', async (t) => {
  const { layer, asRoot, tenantId } = await openSettings(t);
  const put = await call(layer, 'PUT', '/api/settings/pay/label', {
    headers: { ...asRoot, 'idempotency-key': 'ik-tenant' },
    body: { value: 'Tenant label', tenant_id: tenantId },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.level, 'tenant');

  const listed = await call(layer, 'GET', '/api/settings/pay', { headers: { 'x-actor': 'root' } });
  const label = listed.json.settings.find((row) => row.key === 'label');
  assert.equal(label.source, 'tenant');
  assert.equal(label.value, 'Tenant label');
});

test('a secret is sealed, never returned, and unread by the plugin', async (t) => {
  const { layer, asRoot, host, store, log } = await openSettings(t);
  const put = await call(layer, 'PUT', '/api/settings/pay/api_secret', {
    headers: { ...asRoot, 'idempotency-key': 'ik-secret' },
    body: { value: NEEDLE },
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.has_value, true);
  assert.equal(Object.hasOwn(put.json, 'value'), false);
  assert.ok(!JSON.stringify(put.json).includes(NEEDLE));

  const row = await store.get(`SELECT ciphertext FROM secrets WHERE owner = ? AND name = ?`, ['pay', 'api_secret']);
  assert.ok(row);
  assert.ok(row.ciphertext.startsWith('v1.k1.'));
  assert.ok(!row.ciphertext.includes(NEEDLE));

  await assert.rejects(
    () => host.invoke('pay', 'settings.get', ['api_secret']),
    (error) => {
      assert.equal(error.code, 'secret_not_readable');
      return true;
    },
  );

  const listed = await call(layer, 'GET', '/api/settings/pay', { headers: { 'x-actor': 'root' } });
  const secret = listed.json.settings.find((row) => row.key === 'api_secret');
  assert.equal(secret.has_value, true);
  assert.equal(Object.hasOwn(secret, 'value'), false);

  const audits = await store.all(`SELECT action, details_json FROM audit_log`);
  for (const entry of audits) {
    assert.ok(!JSON.stringify(entry).includes(NEEDLE), 'audit must not hold the secret');
  }
  for (const line of log.lines) {
    assert.ok(!line.includes(NEEDLE), 'logs must not hold the secret');
  }

  const scoped = await call(layer, 'PUT', '/api/settings/pay/api_secret', {
    headers: { ...asRoot, 'idempotency-key': 'ik-secret-scoped' },
    body: { value: NEEDLE, store_id: 's1', tenant_id: 't1' },
  });
  assert.equal(scoped.status, 400);
  assert.equal(scoped.json.error.code, 'bad_input');
});

test('undeclared keys, wrong types and missing rights are refused', async (t) => {
  const { layer, asRoot } = await openSettings(t);

  assert.equal(
    (
      await call(layer, 'PUT', '/api/settings/pay/missing', {
        headers: { ...asRoot, 'idempotency-key': 'ik-missing' },
        body: { value: 'x' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(layer, 'PUT', '/api/settings/pay/retries', {
        headers: { ...asRoot, 'idempotency-key': 'ik-retries' },
        body: { value: 'three' },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await call(layer, 'PUT', '/api/settings/pay/mode', {
        headers: { ...asRoot, 'idempotency-key': 'ik-prod' },
        body: { value: 'prod' },
      })
    ).status,
    400,
  );
  assert.equal((await call(layer, 'GET', '/api/settings/unknown', { headers: { 'x-actor': 'root' } })).status, 404);
  assert.equal((await call(layer, 'GET', '/api/settings/pay')).status, 401);

  const asReader = { 'x-actor': 'reader' };
  assert.equal((await call(layer, 'GET', '/api/settings/pay', { headers: asReader })).status, 200);
  assert.equal(
    (
      await call(layer, 'PUT', '/api/settings/pay/mode', {
        headers: { ...asReader, 'idempotency-key': 'ik-reader' },
        body: { value: 'live' },
      })
    ).status,
    403,
  );

  const wrongStore = await call(layer, 'PUT', '/api/settings/pay/mode', {
    headers: { 'x-actor': 'writer-s2', 'idempotency-key': 'ik-wrong-store' },
    body: { value: 'live', tenant_id: 't1', store_id: 's1' },
  });
  assert.equal(wrongStore.status, 403);
});

test('core store.time_zone is set for the default store', async (t) => {
  const { layer, asRoot, settings, store, tenantId, storeId } = await openSettings(t);
  const put = await call(layer, 'PUT', '/api/settings/core/store.time_zone', {
    headers: { ...asRoot, 'idempotency-key': 'ik-tz' },
    body: { value: 'Asia/Kolkata' },
  });
  assert.equal(put.status, 200);
  assert.equal(
    await settings.get(store, {
      owner: 'core',
      key: 'store.time_zone',
      scope: { tenantId, storeId },
    }),
    'Asia/Kolkata',
  );

  const bad = await call(layer, 'PUT', '/api/settings/core/store.time_zone', {
    headers: { ...asRoot, 'idempotency-key': 'ik-bad-tz' },
    body: { value: 'Not/AZone' },
  });
  assert.equal(bad.status, 400);
});

test('a missing master key makes secret writes unavailable', async (t) => {
  const { layer, asRoot } = await openSettings(t, { masterKey: null });
  const put = await call(layer, 'PUT', '/api/settings/pay/api_secret', {
    headers: { ...asRoot, 'idempotency-key': 'ik-no-key' },
    body: { value: NEEDLE },
  });
  assert.equal(put.status, 503);
  assert.equal(put.json.error.code, 'unavailable');
});
