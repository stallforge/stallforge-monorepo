import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { physicalTable } from '../../src/loader/tables.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

function routed(name) {
  return {
    policies: [{ resource: `${name}-greeting`, operations: ['read'] }],
    routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: `${name}-greeting:read` }],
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

const TABLES = {
  tables: [
    {
      name: 'notes',
      columns: [{ name: 'body', type: 'text', nullable: false }],
      unique: [],
      indexes: [],
    },
  ],
};

function buildInstallable(t, { name, version = '1.0.0', reviewed = true, manifest = {} } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'detach-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...routed(name), ...manifest },
    source: greetSource(),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` });
  return { entry, blobs };
}

async function bootWithPlugins(t, plugins) {
  const blobs = new Map();
  const entries = [];
  for (const plugin of plugins) {
    for (const [hash, bytes] of plugin.blobs) blobs.set(hash, bytes);
    entries.push(plugin.entry);
  }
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
  return { h, admin, fx };
}

async function installPlugin(h, admin, entry) {
  const res = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: entry.name,
      version: entry.version,
      confirm: {
        capabilities: entry.capabilities ?? [],
        network_domains: entry.network_domains ?? [],
        dependencies: [],
        unreviewed: false,
      },
    },
  });
  assert.equal(res.status, 200, await res.text());
}

test('detach keeps folder and tables; attach restores readable rows', async (t) => {
  const built = buildInstallable(t, { name: 'keep-data', manifest: TABLES });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);

  const physical = physicalTable('keep-data', 'notes');
  await h.kernel.store.run(
    `INSERT INTO ${physical} (id, scope_key, tenant_id, store_id, version, created_at, updated_at, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['n1', 'store:t1:s1', 't1', 's1', 1, '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', 'hello'],
  );

  const detached = await h.call('POST', '/api/registry/detach', {
    token: admin.token,
    body: { name: 'keep-data' },
  });
  assert.equal(detached.status, 200, await detached.text());

  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  assert.equal(
    list.find((item) => item.name === 'keep-data'),
    undefined,
  );
  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', 'keep-data-1.0.0')));
  assert.equal((await h.kernel.store.get(`SELECT body FROM ${physical} WHERE id = ?`, ['n1']))?.body, 'hello');
  assert.equal((await h.call('GET', '/plugins/keep-data/greet/world', { token: admin.token })).status, 404);

  const row = await h.kernel.store.get(`SELECT detached_at FROM plugin_installs WHERE plugin = ?`, ['keep-data']);
  assert.ok(row.detached_at);
  assert.ok(await h.kernel.store.get(`SELECT action FROM audit_log WHERE action = 'plugin.detach' LIMIT 1`, []));

  const attached = await h.call('POST', '/api/registry/attach', {
    token: admin.token,
    body: { name: 'keep-data' },
  });
  assert.equal(attached.status, 200, await attached.text());
  assert.equal((await h.kernel.store.get(`SELECT body FROM ${physical} WHERE id = ?`, ['n1']))?.body, 'hello');
  assert.equal((await h.call('GET', '/plugins/keep-data/greet/world', { token: admin.token })).status, 200);
});

test('detach refuses dependents and unknown plugins', async (t) => {
  const base = buildInstallable(t, { name: 'base-dep', version: '1.0.0' });
  const child = buildInstallable(t, {
    name: 'needs-base',
    version: '1.0.0',
    manifest: { dependencies: [{ plugin: 'base-dep', range: '^1.0.0' }] },
  });
  const { h, admin } = await bootWithPlugins(t, [base, child]);
  await installPlugin(h, admin, base.entry);
  await installPlugin(h, admin, child.entry);

  const blocked = await h.call('POST', '/api/registry/detach', {
    token: admin.token,
    body: { name: 'base-dep' },
  });
  assert.equal(blocked.status, 409);
  const body = await blocked.json();
  assert.equal(body.error?.code, 'conflict');
  assert.equal(body.error?.details?.reason, 'has_dependents');
  assert.ok(body.error?.details?.dependents?.includes('needs-base'));

  const missing = await h.call('POST', '/api/registry/detach', {
    token: admin.token,
    body: { name: 'no-such-plugin' },
  });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error?.details?.reason, 'not_installed');
});

test('attach of an attached plugin is already_installed; detach does not drop tables', async (t) => {
  const built = buildInstallable(t, { name: 'still-on', manifest: TABLES });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);
  const physical = physicalTable('still-on', 'notes');
  await h.kernel.store.run(
    `INSERT INTO ${physical} (id, scope_key, tenant_id, store_id, version, created_at, updated_at, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['x', 'store:t1:s1', 't1', 's1', 1, '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', 'kept'],
  );

  const attach = await h.call('POST', '/api/registry/attach', {
    token: admin.token,
    body: { name: 'still-on' },
  });
  assert.equal(attach.status, 409);
  assert.equal((await attach.json()).error?.details?.reason, 'already_installed');

  await h.call('POST', '/api/registry/detach', { token: admin.token, body: { name: 'still-on' } });
  assert.equal((await h.kernel.store.get(`SELECT body FROM ${physical} WHERE id = ?`, ['x']))?.body, 'kept');
});

test('detach and attach refuse without a session', async (t) => {
  const built = buildInstallable(t, { name: 'auth-check' });
  const { h } = await bootWithPlugins(t, [built]);
  assert.equal((await h.call('POST', '/api/registry/detach', { body: { name: 'auth-check' } })).status, 401);
  assert.equal((await h.call('POST', '/api/registry/attach', { body: { name: 'auth-check' } })).status, 401);
});

test('repeated detach after detach answers not_installed', async (t) => {
  const built = buildInstallable(t, { name: 'once-off' });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);
  assert.equal(
    (await h.call('POST', '/api/registry/detach', { token: admin.token, body: { name: 'once-off' } })).status,
    200,
  );
  const again = await h.call('POST', '/api/registry/detach', {
    token: admin.token,
    body: { name: 'once-off' },
  });
  assert.equal(again.status, 404);
  assert.equal((await again.json()).error?.details?.reason, 'not_installed');
});
