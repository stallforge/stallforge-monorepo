import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { createInstalls } from '../../src/registry/installs.mjs';
import { createNotices } from '../../src/registry/notices.mjs';
import { runRevocationSweep } from '../../src/registry/revocation.mjs';
import { createRegistryService } from '../../src/registry/service.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { adminSession, tempDir, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function buildInstallable(t, { name = 'widget-x', version = '1.0.0', reviewed = true, manifest = {} } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'revoke-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: {
      type: 'example',
      version,
      capabilities: [],
      ...ROUTED,
      ...manifest,
    },
    source: pluginSource(name),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` });
  return { written, entry, blobs };
}

async function bootWithRegistry(t, { entry, blobs, extraPlugins = [], revoked = [] } = {}) {
  const now = new Date();
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const expires = new Date(now.getTime() + 14 * 86400_000).toISOString();
  const certExpires = new Date(now.getTime() + 90 * 86400_000).toISOString();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: [entry, ...extraPlugins],
    blobs,
    now,
    issued_at: issued,
    expires_at: expires,
    not_before: issued,
    cert_expires_at: certExpires,
    revoked,
    version: 1,
  });
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
    registryFetch: fx.fetchBytes,
    registryRootKeys: fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  const refreshed = await h.call('POST', '/api/registries/official/refresh', { token: admin.token });
  const state = await refreshed.json();
  assert.equal(refreshed.status, 200, JSON.stringify(state));
  assert.equal(state.status, 'ok', JSON.stringify(state));
  return { h, admin, fx };
}

async function installPlugin(h, admin, entry) {
  const installed = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: entry.name,
      version: entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  const body = await installed.json();
  assert.equal(installed.status, 200, JSON.stringify(body));
  return body;
}

async function publishRevocation(fx, entry, { critical = true, reason = 'security fix', version = 2 } = {}) {
  const now = new Date();
  fx.resignIndex({
    ...fx.index,
    version,
    issued_at: new Date(now.getTime() - 3600_000).toISOString(),
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    plugins: fx.index.plugins,
    revoked: [
      {
        name: entry.name,
        version: entry.version,
        critical,
        reason,
        revoked_at: now.toISOString(),
      },
    ],
  });
}

async function refreshAndSweep(h, admin) {
  const refreshed = await h.call('POST', '/api/registries/official/refresh', { token: admin.token });
  assert.equal(refreshed.status, 200, await refreshed.text());
  return h.kernel.services.housekeeping.registryRefresh();
}

function countAudits(store, action) {
  return store.all(`SELECT id, outcome, details_json FROM audit_log WHERE action = ?`, [action]);
}

test('critical revocation disables the installed plugin with audit and notice', async (t) => {
  const { entry, blobs } = buildInstallable(t);
  const { h, admin, fx } = await bootWithRegistry(t, { entry, blobs });
  await installPlugin(h, admin, entry);

  const beforeProbe = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  assert.equal(beforeProbe.status, 200);

  await publishRevocation(fx, entry, { critical: true });
  await refreshAndSweep(h, admin);

  const afterProbe = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  assert.notEqual(afterProbe.status, 200);

  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  const listEntry = list.find((item) => item.name === entry.name);
  assert.ok(listEntry);
  assert.equal(listEntry.enabled, false);

  const row = await h.kernel.store.get(`SELECT * FROM plugin_installs WHERE plugin = ? AND version = ?`, [
    entry.name,
    entry.version,
  ]);
  assert.ok(row.revoked_at);
  assert.equal(row.revoke_critical, 1);

  const revokedAudits = await countAudits(h.kernel.store, 'plugin.revoked');
  assert.equal(revokedAudits.length, 1);
  const disableAudits = await countAudits(h.kernel.store, 'plugin.revoked_disable');
  assert.equal(disableAudits.length, 1);

  const noticesRes = await h.call('GET', '/api/registry/notices', { token: admin.token });
  const noticesBody = await noticesRes.json();
  assert.equal(noticesRes.status, 200, JSON.stringify(noticesBody));
  const critical = noticesBody.notices.filter(
    (n) => n.kind === 'revoked' && n.code === 'revoked_critical' && n.plugin === entry.name,
  );
  assert.equal(critical.length, 1);
  assert.equal(critical[0].severity, 'critical');

  await refreshAndSweep(h, admin);
  assert.equal((await countAudits(h.kernel.store, 'plugin.revoked')).length, 1);
  assert.equal((await countAudits(h.kernel.store, 'plugin.revoked_disable')).length, 1);
  const again = await h.call('GET', '/api/registry/notices', { token: admin.token });
  const againBody = await again.json();
  assert.equal(
    againBody.notices.filter((n) => n.kind === 'revoked' && n.plugin === entry.name && n.code === 'revoked_critical')
      .length,
    1,
  );
});

test('notices route refuses without a session', async (t) => {
  const { entry, blobs } = buildInstallable(t);
  const { h } = await bootWithRegistry(t, { entry, blobs });
  const anon = await h.call('GET', '/api/registry/notices');
  assert.equal(anon.status, 401);
});

test('non-critical revocation warns without disabling', async (t) => {
  const { entry, blobs } = buildInstallable(t, { name: 'widget-warn' });
  const { h, admin, fx } = await bootWithRegistry(t, { entry, blobs });
  await installPlugin(h, admin, entry);
  await publishRevocation(fx, entry, { critical: false, reason: 'advisory' });
  await refreshAndSweep(h, admin);

  const probe = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  assert.equal(probe.status, 200);

  const row = await h.kernel.store.get(`SELECT * FROM plugin_installs WHERE plugin = ? AND version = ?`, [
    entry.name,
    entry.version,
  ]);
  assert.ok(row.revoked_at);
  assert.equal(row.revoke_critical, 0);
  assert.equal((await countAudits(h.kernel.store, 'plugin.revoked_disable')).length, 0);
  assert.equal((await countAudits(h.kernel.store, 'plugin.revoked')).length, 1);

  const noticesRes = await h.call('GET', '/api/registry/notices', { token: admin.token });
  const body = await noticesRes.json();
  const warning = body.notices.find((n) => n.plugin === entry.name && n.code === 'revoked');
  assert.ok(warning);
  assert.equal(warning.severity, 'warning');
});

test('critical revocation disables dependents first', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const deactivated = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'lib-rev',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/lib-rev',
    });
  });

  const states = new Map([
    ['lib-rev', 'active'],
    ['app-rev', 'active'],
    ['other-x', 'active'],
  ]);
  const manifests = {
    'lib-rev': { version: '1.0.0', dependencies: [] },
    'app-rev': { version: '1.0.0', dependencies: [{ plugin: 'lib-rev', range: '1.0.0' }] },
    'other-x': { version: '1.0.0', dependencies: [] },
  };

  await runRevocationSweep({
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return {
          revoked: [{ name: 'lib-rev', version: '1.0.0', critical: true, reason: 'broken dep' }],
        };
      },
      async list() {
        return { registries: [] };
      },
    },
    loader: {
      list: () =>
        [...states.entries()].map(([name, state]) => ({
          name,
          state,
          version: '1.0.0',
        })),
      get: (name) => ({ name, state: states.get(name), version: '1.0.0' }),
      manifestOf: (name) => manifests[name] ?? null,
    },
    activation: {
      async deactivate(name) {
        deactivated.push(name);
        states.set(name, 'deactivated');
      },
    },
  });

  assert.deepEqual(deactivated, ['app-rev', 'lib-rev']);
  assert.ok(!deactivated.includes('other-x'));
  const depAudit = auditEntries.find(
    (entry) =>
      entry.action === 'plugin.revoked_disable' &&
      entry.details?.reason === 'dependency_revoked' &&
      entry.details?.plugin === 'app-rev',
  );
  assert.ok(depAudit);
  assert.ok((await notices.active()).some((n) => n.plugin === 'app-rev'));
  assert.ok((await notices.active()).some((n) => n.plugin === 'lib-rev'));
});

test('foreign registry cannot revoke an official install', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'widget-foreign',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/widget-foreign',
    });
  });

  const indexes = {
    official: { revoked: [] },
    added: {
      revoked: [{ name: 'widget-foreign', version: '1.0.0', critical: true, reason: 'hostile' }],
    },
  };

  await runRevocationSweep({
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor(id) {
        return indexes[id] ?? null;
      },
      async list() {
        return {
          registries: [
            { id: 'official', enabled: true, state: { status: 'ok' } },
            { id: 'added', enabled: true, state: { status: 'ok' } },
          ],
        };
      },
    },
  });

  assert.equal((await installs.get('widget-foreign', '1.0.0')).revoked_at, null);
  assert.equal(auditEntries.length, 0);
  assert.equal((await notices.active()).filter((n) => n.kind === 'revoked').length, 0);
});

test('uploaded plugins are never revoked', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'upload-x',
      version: '1.0.0',
      source_kind: 'upload',
      registry_id: null,
      reviewed: true,
      author_verified: false,
      dir: '/tmp/upload-x',
    });
  });
  const result = await runRevocationSweep({
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return {
          revoked: [{ name: 'upload-x', version: '1.0.0', critical: true, reason: 'nope' }],
        };
      },
      async list() {
        return { registries: [] };
      },
    },
  });
  assert.equal(result.warned.length, 0);
  assert.equal(auditEntries.length, 0);
  const row = await installs.get('upload-x', '1.0.0');
  assert.equal(row.revoked_at, null);
});

test('stale and refused indexes keep applying last verified revocations', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'widget-stale',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/widget-stale',
    });
  });

  const index = {
    format: 1,
    version: 2,
    plugins: [],
    revoked: [{ name: 'widget-stale', version: '1.0.0', critical: false, reason: 'old' }],
  };

  const result = await runRevocationSweep({
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor(_id, opts = {}) {
        assert.equal(opts.allowStale, true);
        return index;
      },
      async list() {
        return {
          registries: [
            {
              id: 'official',
              enabled: true,
              state: { status: 'unreachable', reason: 'failed', expires_at: '2020-01-01T00:00:00.000Z' },
            },
          ],
        };
      },
    },
  });
  assert.equal(result.warned.length, 1);
  const row = await installs.get('widget-stale', '1.0.0');
  assert.ok(row.revoked_at);
  const active = await notices.active();
  assert.ok(active.some((n) => n.kind === 'registry_stale' && n.code === 'unreachable'));
});

test('un-revoke closes the revoked notice but keeps revoked_at', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const audit = { recordNow: async () => ({ id: 'a1' }) };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'widget-clear',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/widget-clear',
    });
  });

  let revokedList = [{ name: 'widget-clear', version: '1.0.0', critical: true, reason: 'bad' }];
  const ctx = {
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return { revoked: revokedList };
      },
      async list() {
        return { registries: [{ id: 'official', enabled: true, state: { status: 'ok' } }] };
      },
    },
    activation: null,
    loader: null,
  };
  await runRevocationSweep(ctx);
  assert.ok((await notices.active()).some((n) => n.code === 'revoked_critical'));
  const before = await installs.get('widget-clear', '1.0.0');
  assert.ok(before.revoked_at);

  revokedList = [];
  await runRevocationSweep(ctx);
  const active = await notices.active();
  assert.equal(active.filter((n) => n.code === 'revoked_critical' || n.code === 'revoked').length, 0);
  assert.ok(active.some((n) => n.code === 'revocation_cleared'));
  assert.match(active.find((n) => n.code === 'revocation_cleared').message, /no longer lists/);
  const after = await installs.get('widget-clear', '1.0.0');
  assert.equal(after.revoked_at, before.revoked_at);
});

test('re-enabled critical plugin is switched off again on the next sweep', async (t) => {
  const { entry, blobs } = buildInstallable(t, { name: 'widget-reenable' });
  const { h, admin, fx } = await bootWithRegistry(t, { entry, blobs });
  await installPlugin(h, admin, entry);
  await publishRevocation(fx, entry, { critical: true });
  await refreshAndSweep(h, admin);

  const enable = await h.call('POST', `/api/plugins/${entry.name}/activate`, { token: admin.token });
  assert.equal(enable.status, 200, await enable.text());
  const mid = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  assert.equal(mid.status, 200);

  const disablesBefore = (await countAudits(h.kernel.store, 'plugin.revoked_disable')).length;
  await h.kernel.services.housekeeping.registryRefresh();
  const disablesAfter = (await countAudits(h.kernel.store, 'plugin.revoked_disable')).length;
  assert.ok(disablesAfter > disablesBefore);

  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  assert.equal(list.find((item) => item.name === entry.name)?.enabled, false);
});

test('sweep three times creates one revoked audit and one notice', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'widget-once',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/widget-once',
    });
  });
  const ctx = {
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return {
          revoked: [{ name: 'widget-once', version: '1.0.0', critical: false, reason: 'once' }],
        };
      },
      async list() {
        return { registries: [] };
      },
    },
  };
  await runRevocationSweep(ctx);
  await runRevocationSweep(ctx);
  await runRevocationSweep(ctx);
  assert.equal(auditEntries.filter((e) => e.action === 'plugin.revoked').length, 1);
  assert.equal((await notices.active()).filter((n) => n.plugin === 'widget-once').length, 1);
});

test('failing deactivation audits failure and retries next sweep', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'widget-fail',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/widget-fail',
    });
  });
  let calls = 0;
  const ctx = {
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return {
          revoked: [{ name: 'widget-fail', version: '1.0.0', critical: true, reason: 'crit' }],
        };
      },
      async list() {
        return { registries: [] };
      },
    },
    loader: {
      list: () => [{ name: 'widget-fail', state: 'active', version: '1.0.0' }],
      get: () => ({ name: 'widget-fail', state: 'active', version: '1.0.0' }),
      manifestOf: () => ({ version: '1.0.0', dependencies: [] }),
    },
    activation: {
      async deactivate() {
        calls += 1;
        const err = new Error('swap failed');
        err.code = 'conflict';
        throw err;
      },
    },
  };
  await runRevocationSweep(ctx);
  await runRevocationSweep(ctx);
  assert.equal(calls, 2);
  const failures = auditEntries.filter((e) => e.action === 'plugin.revoked_disable' && e.outcome === 'failure');
  assert.equal(failures.length, 2);
  assert.equal(failures[0].details.code, 'conflict');
  assert.ok((await notices.active()).some((n) => n.code === 'revoked_critical'));
});

test('critical on an already inactive plugin writes notice without swap', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  let swaps = 0;
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'widget-off',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'official',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/widget-off',
    });
  });
  await runRevocationSweep({
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return {
          revoked: [{ name: 'widget-off', version: '1.0.0', critical: true, reason: 'crit' }],
        };
      },
      async list() {
        return { registries: [] };
      },
    },
    loader: {
      list: () => [{ name: 'widget-off', state: 'deactivated', version: '1.0.0' }],
      get: () => ({ name: 'widget-off', state: 'deactivated', version: '1.0.0' }),
      manifestOf: () => ({ version: '1.0.0', dependencies: [] }),
    },
    activation: {
      async deactivate() {
        swaps += 1;
      },
    },
  });
  assert.equal(swaps, 0);
  assert.ok((await installs.get('widget-off', '1.0.0')).revoked_at);
  assert.ok((await notices.active()).some((n) => n.code === 'revoked_critical'));
  assert.equal(auditEntries.filter((e) => e.action === 'plugin.revoked').length, 1);
  assert.equal(auditEntries.filter((e) => e.action === 'plugin.revoked_disable').length, 0);
});

test('indexFor allowStale returns last good when unreachable', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const fx = makeRegistryFixture({ baseUrl: DEFAULT_REGISTRY_URL, version: 5 });
  const service = createRegistryService({
    store,
    clock: () => fx.now,
    fetchBytes: fx.fetchBytes,
    rootKeys: fx.rootKeys,
  });
  await service.ensureOfficial();
  await store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  await service.refresh('official');
  await store.run(
    `UPDATE registry_state SET status = 'unreachable', reason = 'failed' WHERE registry_id = 'official'`,
    [],
  );
  assert.equal(await service.indexFor('official'), null);
  const stale = await service.indexFor('official', { allowStale: true });
  assert.ok(stale);
  assert.equal(stale.version, 5);
});

test('housekeeping runs sweeps even when refresh is skipped by the window', async () => {
  let refreshes = 0;
  let sweeps = 0;
  const now = 1_000_000;
  const housekeeping = (await import('../../src/registry/housekeeping.mjs')).createRegistryHousekeeping({
    registry: {
      async list() {
        return { registries: [{ id: 'official', enabled: true }] };
      },
      async refreshAll() {
        refreshes += 1;
        return { ok: true };
      },
    },
    sweeps: [
      {
        name: 'probe',
        async run() {
          sweeps += 1;
          return { ok: true };
        },
      },
    ],
    clock: () => new Date(now),
  });
  await housekeeping.registryRefresh();
  await housekeeping.registryRefresh();
  assert.equal(refreshes, 1);
  assert.equal(sweeps, 2);
});

test('a plugin installed from an added registry is revoked only by that registry', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const auditEntries = [];
  const audit = {
    recordNow: async (entry) => {
      auditEntries.push(entry);
      return { id: `a-${auditEntries.length}` };
    },
  };
  await store.transaction(async (tx) => {
    await installs.record(tx, {
      plugin: 'from-added',
      version: '1.0.0',
      source_kind: 'registry',
      registry_id: 'added',
      reviewed: true,
      author_verified: true,
      dir: '/tmp/from-added',
    });
  });

  await runRevocationSweep({
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor(id) {
        if (id === 'official') {
          return { revoked: [{ name: 'from-added', version: '1.0.0', critical: true, reason: 'official says no' }] };
        }
        if (id === 'added') {
          return { revoked: [{ name: 'from-added', version: '1.0.0', critical: false, reason: 'from owner' }] };
        }
        return null;
      },
      async list() {
        return { registries: [] };
      },
    },
  });

  const row = await installs.get('from-added', '1.0.0');
  assert.ok(row.revoked_at);
  assert.equal(row.revoke_critical, 0);
  assert.equal(row.revoke_reason, 'from owner');
  assert.equal(auditEntries.filter((e) => e.action === 'plugin.revoked').length, 1);
});

test('registry_stale notice closes when the registry returns to ok', async (t) => {
  const dir = tempDir(t);
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(() => store.close());
  const installs = createInstalls({ store });
  const notices = createNotices({ store });
  const audit = { recordNow: async () => ({ id: 'a1' }) };
  let status = 'refused';
  const ctx = {
    store,
    installs,
    notices,
    audit,
    registry: {
      async indexFor() {
        return { revoked: [] };
      },
      async list() {
        return {
          registries: [
            {
              id: 'official',
              enabled: true,
              state: {
                status,
                reason: status === 'refused' ? 'bad_index_signature' : null,
                index_version: 2,
                expires_at: new Date(Date.now() + 86400_000).toISOString(),
              },
            },
          ],
        };
      },
    },
  };
  await runRevocationSweep(ctx);
  assert.ok((await notices.active()).some((n) => n.kind === 'registry_stale' && n.code === 'refused'));
  status = 'ok';
  await runRevocationSweep(ctx);
  assert.equal((await notices.active()).filter((n) => n.kind === 'registry_stale').length, 0);
});
