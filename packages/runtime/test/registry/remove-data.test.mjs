import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { physicalTable } from '../../src/loader/tables.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

function routed(name) {
  return {
    policies: [{ resource: `${name}-greeting`, operations: ['read'] }],
    routes: [
      {
        method: 'GET',
        path: '/greet/:who',
        handler: 'greet',
        policy: `${name}-greeting:read`,
      },
    ],
  };
}

function greetSource() {
  return [
    'export const handlers = {',
    '  greet: async (request) => ({ status: 200, body: { hello: request.params.who } }),',
    '};',
    'export default { async activate() {}, async dispose() {} };',
    '',
  ].join('\n');
}

function tablesOf() {
  return {
    tables: [
      {
        name: 'notes',
        columns: [{ name: 'body', type: 'text', nullable: false }],
        unique: [],
        indexes: [],
      },
    ],
  };
}

function buildInstallable(t, { name, version = '1.0.0' } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'remove-data-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...routed(name), ...tablesOf() },
    source: greetSource(),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed: true, summary: `${name} summary` });
  return { entry, blobs };
}

async function bootWithPlugins(t, plugins) {
  const blobs = new Map();
  const entries = plugins.map((plugin) => {
    for (const [hash, bytes] of plugin.blobs) blobs.set(hash, bytes);
    return plugin.entry;
  });
  const now = new Date();
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const expires = new Date(now.getTime() + 14 * 86400_000).toISOString();
  const certExpires = new Date(now.getTime() + 90 * 86400_000).toISOString();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: entries,
    blobs,
    now,
    issued_at: issued,
    expires_at: expires,
    not_before: issued,
    cert_expires_at: certExpires,
  });
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
    registryFetch: fx.fetchBytes,
    registryRootKeys: fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  assert.equal((await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).status, 200);
  return { h, admin };
}

async function installPlugin(h, admin, entry) {
  const res = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: entry.name,
      version: entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  assert.equal(res.status, 200, await res.text());
}

async function seedRow(store, plugin, id, body) {
  const physical = physicalTable(plugin, 'notes');
  await store.run(
    `INSERT INTO ${physical} (id, scope_key, tenant_id, store_id, version, created_at, updated_at, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, 'store:t1:s1', 't1', 's1', 1, '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', body],
  );
  return physical;
}

test('remove-data refuses while attached and on confirm mismatch', async (t) => {
  const built = buildInstallable(t, { name: 'pay' });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);

  const still = await h.call('POST', '/api/registry/remove-data', {
    token: admin.token,
    body: { name: 'pay', confirm_name: 'pay' },
  });
  assert.equal(still.status, 409);
  assert.equal((await still.json()).error?.details?.reason, 'still_attached');

  await h.call('POST', '/api/registry/detach', { token: admin.token, body: { name: 'pay' } });
  const mismatch = await h.call('POST', '/api/registry/remove-data', {
    token: admin.token,
    body: { name: 'pay', confirm_name: 'pay-extra' },
  });
  assert.equal(mismatch.status, 400);
  assert.equal((await mismatch.json()).error?.details?.reason, 'confirm_name_mismatch');
  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', 'pay-1.0.0')));
});

test('remove-data drops only that plugin tables settings and secrets', async (t) => {
  const pay = buildInstallable(t, { name: 'pay' });
  const payExtra = buildInstallable(t, { name: 'pay-extra' });
  const { h, admin } = await bootWithPlugins(t, [pay, payExtra]);
  await installPlugin(h, admin, pay.entry);
  await installPlugin(h, admin, payExtra.entry);

  const payTable = await seedRow(h.kernel.store, 'pay', 'a', 'pay-row');
  const extraTable = await seedRow(h.kernel.store, 'pay-extra', 'b', 'extra-row');

  const settings = createSettings({ audit: h.kernel.audit, vault: h.kernel.vault });
  await h.kernel.store.transaction(async (tx) => {
    await settings.set(tx, {
      owner: 'pay',
      key: 'mode',
      value: 'live',
      scope: {},
      actor: { type: 'staff', id: 'owner' },
    });
    await settings.set(tx, {
      owner: 'pay-extra',
      key: 'mode',
      value: 'safe',
      scope: {},
      actor: { type: 'staff', id: 'owner' },
    });
    await h.kernel.vault.put(tx, { owner: 'pay', name: 'token', plaintext: 'secret-pay' });
    await h.kernel.vault.put(tx, { owner: 'pay-extra', name: 'token', plaintext: 'secret-extra' });
  });

  await h.call('POST', '/api/registry/detach', { token: admin.token, body: { name: 'pay' } });
  const removed = await h.call('POST', '/api/registry/remove-data', {
    token: admin.token,
    body: { name: 'pay', confirm_name: 'pay' },
  });
  const body = await removed.json();
  assert.equal(removed.status, 200, JSON.stringify(body));
  assert.equal(body.removed.tables, 1);
  assert.ok(body.removed.settings >= 1);
  assert.ok(body.removed.secrets >= 1);

  const payGone = await h.kernel.store
    .get(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`, [payTable])
    .catch(() => null);
  assert.equal(payGone, null);
  assert.equal((await h.kernel.store.get(`SELECT body FROM ${extraTable} WHERE id = ?`, ['b']))?.body, 'extra-row');
  assert.equal(await settings.get(h.kernel.store, { owner: 'pay', key: 'mode', scope: {} }), undefined);
  assert.equal(await settings.get(h.kernel.store, { owner: 'pay-extra', key: 'mode', scope: {} }), 'safe');
  assert.equal(await h.kernel.vault.get(h.kernel.store, { owner: 'pay', name: 'token' }), null);
  assert.equal(await h.kernel.vault.get(h.kernel.store, { owner: 'pay-extra', name: 'token' }), 'secret-extra');

  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', 'pay-1.0.0')));
  const install = await h.kernel.store.get(`SELECT detached_at FROM plugin_installs WHERE plugin = ?`, ['pay']);
  assert.ok(install?.detached_at);

  const audit = await h.kernel.store.get(
    `SELECT details_json FROM audit_log WHERE action = 'plugin.remove_data' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  const details = JSON.parse(audit.details_json);
  assert.equal(details.tables_dropped, 1);
  assert.ok(details.vault_rows_removed >= 1);
  assert.equal(JSON.stringify(details).includes('secret-pay'), false);

  // Approvals were cleared; confirm capabilities again, then attach with empty tables.
  const manifestPath = path.join(h.dir, 'plugins', 'pay-1.0.0', 'plugin.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  await h.kernel.store.transaction((tx) =>
    h.kernel.loader.core.registry.recordApproval(tx, {
      manifest,
      approvedBy: 'test',
      actor: { type: 'staff', id: 'owner' },
    }),
  );
  const attached = await h.call('POST', '/api/registry/attach', {
    token: admin.token,
    body: { name: 'pay' },
  });
  assert.equal(attached.status, 200, await attached.text());
  const decl = await h.kernel.store.get(`SELECT plugin FROM plugin_declarations WHERE plugin = ?`, ['pay']);
  assert.ok(decl, 'attach recreates the table declaration');
  const recreated = physicalTable('pay', 'notes');
  const table = await h.kernel.store.get(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, [
    recreated,
  ]);
  assert.ok(table, 'attach recreates plugin tables');
  const empty = await h.kernel.store.get(`SELECT COUNT(*) AS n FROM ${recreated}`, []);
  assert.equal(Number(empty.n), 0);
});

test('remove-data refuses without a session', async (t) => {
  const built = buildInstallable(t, { name: 'auth-rm' });
  const { h } = await bootWithPlugins(t, [built]);
  assert.equal(
    (await h.call('POST', '/api/registry/remove-data', { body: { name: 'auth-rm', confirm_name: 'auth-rm' } })).status,
    401,
  );
});

test('settings and vault removeByOwner delete only that owner', async (t) => {
  const built = buildInstallable(t, { name: 'owner-a' });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);
  const settings = createSettings({ audit: h.kernel.audit, vault: h.kernel.vault });
  await h.kernel.store.transaction(async (tx) => {
    await settings.set(tx, {
      owner: 'owner-a',
      key: 'k',
      value: 1,
      scope: {},
      actor: { type: 'staff', id: 'owner' },
    });
    await settings.set(tx, {
      owner: 'core',
      key: 'k',
      value: 2,
      scope: {},
      actor: { type: 'staff', id: 'owner' },
    });
    await h.kernel.vault.put(tx, { owner: 'owner-a', name: 's', plaintext: 'a' });
    await h.kernel.vault.put(tx, { owner: 'core', name: 's', plaintext: 'c' });
  });
  await h.kernel.store.transaction(async (tx) => {
    assert.equal(await settings.removeByOwner(tx, 'owner-a'), 1);
    assert.equal(await h.kernel.vault.removeByOwner(tx, 'owner-a'), 1);
  });
  assert.equal(await settings.get(h.kernel.store, { owner: 'core', key: 'k', scope: {} }), 2);
  assert.equal(await h.kernel.vault.get(h.kernel.store, { owner: 'core', name: 's' }), 'c');
});
