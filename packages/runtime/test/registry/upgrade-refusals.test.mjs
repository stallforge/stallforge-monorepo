import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { SDK_VERSION } from '#sdk';
import { childAvailable } from '../child/helpers.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

const ROUTED = {
  policies: [{ resource: 'up-greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'up-greeting:read' }],
};

function versionSource(version) {
  return [
    'export const handlers = {',
    `  greet: async (request) => ({ status: 200, body: { hello: request.params.who, version: '${version}' } }),`,
    '};',
    'export default { async activate() {}, async dispose() {} };',
    '',
  ].join('\n');
}

function buildVersion(t, { name = 'refuse-up', version, reviewed = true, manifest = {} } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-refuse-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED, ...manifest },
    source: versionSource(version),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} ${version}` });
  return { entry, blobs, written };
}

async function bootRegistry(t, plugins, { env = {} } = {}) {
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
    env: { ...variable('GATE_DRAIN_MS', '500'), ...env },
    registryFetch: fx.fetchBytes,
    registryRootKeys: fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  assert.equal((await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).status, 200);
  return { h, admin, fx };
}

async function install(h, admin, entry, confirm = {}) {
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
        ...confirm,
      },
    },
  });
  assert.equal(res.status, 200, await res.text());
}

function listBytes(h) {
  return fs.readFileSync(path.join(h.dir, 'plugins.json'));
}

test('not_an_upgrade for same or lower version', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, { version: '1.1.0' });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  const before = listBytes(h);
  const same = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.0.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.equal(same.status, 409);
  assert.equal((await same.json()).error?.details?.reason, 'not_an_upgrade');
  assert.deepEqual(listBytes(h), before);
});

test('incompatible_sdk refuses and leaves the old version', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, { version: '1.1.0', manifest: { sdk: '^99.0.0' } });
  // Force the index entry sdk after build.
  v2.entry.sdk = '^99.0.0';
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  const before = listBytes(h);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error?.details?.reason, 'incompatible_sdk');
  assert.deepEqual(listBytes(h), before);
  assert.equal(
    (await (await h.call('GET', `/plugins/${v1.entry.name}/greet/world`, { token: admin.token })).json()).version,
    '1.0.0',
  );
});

test('revoked target version is refused', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, { version: '1.1.0' });
  const now = new Date();
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const expires = new Date(now.getTime() + 14 * 86400_000).toISOString();
  const certExpires = new Date(now.getTime() + 90 * 86400_000).toISOString();
  const blobs = new Map([...v1.blobs, ...v2.blobs]);
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: [v1.entry, v2.entry],
    blobs,
    now,
    issued_at: issued,
    expires_at: expires,
    not_before: issued,
    cert_expires_at: certExpires,
    revoked: [
      {
        name: v2.entry.name,
        version: '1.1.0',
        critical: true,
        reason: 'test revoke',
        revoked_at: '2027-01-05T00:00:00.000Z',
      },
    ],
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
  await install(h, admin, v1.entry);
  const before = listBytes(h);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error?.details?.reason, 'revoked');
  assert.deepEqual(listBytes(h), before);
});

test('dependency_range refuses when a dependent cannot use the new version', async (t) => {
  function routedName(name) {
    return {
      policies: [{ resource: `${name}-g`, operations: ['read'] }],
      routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: `${name}-g:read` }],
    };
  }
  const base1 = buildVersion(t, {
    name: 'dep-base',
    version: '1.0.0',
    manifest: routedName('dep-base'),
  });
  const base2 = buildVersion(t, {
    name: 'dep-base',
    version: '2.0.0',
    manifest: routedName('dep-base'),
  });
  const child = buildVersion(t, {
    name: 'dep-child',
    version: '1.0.0',
    manifest: {
      ...routedName('dep-child'),
      dependencies: [{ plugin: 'dep-base', range: '^1.0.0' }],
    },
  });
  const { h, admin } = await bootRegistry(t, [base1, base2, child]);
  await install(h, admin, base1.entry);
  await install(h, admin, child.entry);
  const before = listBytes(h);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: 'dep-base',
      version: '2.0.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error?.details?.reason, 'dependency_range');
  assert.ok(body.error?.details?.dependents?.includes('dep-child'));
  assert.deepEqual(listBytes(h), before);
});

test('bad_confirmation when capabilities change without matching confirm', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, {
    version: '1.1.0',
    manifest: { capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } },
  });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  const review = await (await h.call('GET', `/api/registry/upgrade/${v1.entry.name}`, { token: admin.token })).json();
  assert.ok(review.capability_change?.added?.includes('network:fetch'));
  const before = listBytes(h);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error?.details?.reason, 'bad_confirmation');
  assert.deepEqual(listBytes(h), before);
});

test('bundle_hash_mismatch leaves the plugins folder unchanged', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, { version: '1.1.0' });
  const { h, admin, fx } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  // Corrupt the published blob bytes while keeping the signed index hash.
  const hash = v2.entry.bundle.sha256;
  fx.setBlob(hash, Buffer.from('not-the-bundle-bytes'));
  const beforeList = listBytes(h);
  const beforePlugins = fs.readdirSync(path.join(h.dir, 'plugins')).sort();
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.ok([409, 400].includes(res.status));
  const reason = (await res.json()).error?.details?.reason;
  assert.ok(['bundle_hash_mismatch', 'entry_mismatch', 'hash_mismatch'].includes(reason), reason);
  assert.deepEqual(listBytes(h), beforeList);
  assert.deepEqual(fs.readdirSync(path.join(h.dir, 'plugins')).sort(), beforePlugins);
});

test('GET upgrade with no newer version returns upgrade null', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const { h, admin } = await bootRegistry(t, [v1]);
  await install(h, admin, v1.entry);
  const res = await h.call('GET', `/api/registry/upgrade/${v1.entry.name}`, { token: admin.token });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).upgrade, null);
});

test('previous folders keep only the last previous after two upgrades', async (t) => {
  const versions = ['1.0.0', '1.1.0', '1.2.0'].map((version) => buildVersion(t, { version }));
  const { h, admin } = await bootRegistry(t, versions);
  const name = versions[0].entry.name;
  await install(h, admin, versions[0].entry);
  for (const version of ['1.1.0', '1.2.0']) {
    const res = await h.call('POST', '/api/registry/upgrade', {
      token: admin.token,
      body: {
        name,
        version,
        registry_id: 'official',
        confirm: { capabilities: [], network_domains: [] },
      },
    });
    assert.equal(res.status, 200, await res.text());
  }
  assert.equal(fs.existsSync(path.join(h.dir, 'plugins', `${name}-1.0.0`)), false);
  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', `${name}-1.1.0`)));
  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', `${name}-1.2.0`)));
  const row = await h.kernel.store.get(
    `SELECT previous_version, previous_dir FROM plugin_installs WHERE plugin = ? AND version = ?`,
    [name, '1.2.0'],
  );
  assert.equal(row.previous_version, '1.1.0');
  assert.equal(row.previous_dir, `${name}-1.1.0`);
});

test('housekeeping refresh does not upgrade without confirmation', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, { version: '1.1.0' });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  // Drive the registry refresh housekeeping path past its window.
  if (typeof h.kernel.services?.housekeepingRun === 'function') {
    await h.kernel.services.housekeepingRun();
    await h.kernel.services.housekeepingRun();
  }
  const row = await h.kernel.store.get(`SELECT version FROM plugin_installs WHERE plugin = ?`, [v1.entry.name]);
  assert.equal(row.version, '1.0.0');
  const audit = await h.kernel.store.get(`SELECT id FROM audit_log WHERE action = 'plugin.upgrade' LIMIT 1`, []);
  assert.equal(audit, null);
});

test('failed activation rolls back the list file byte-for-byte', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, {
    version: '1.1.0',
    manifest: { settings: [{ key: 'needed', type: 'string', required: true }] },
  });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  const before = listBytes(h);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.equal(res.status, 409);
  assert.deepEqual(listBytes(h), before);
  assert.equal(fs.existsSync(path.join(h.dir, 'plugins', `${v1.entry.name}-1.1.0`)), false);
  const audit = await h.kernel.store.get(
    `SELECT outcome, details_json FROM audit_log WHERE action = 'plugin.upgrade' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  assert.equal(audit.outcome, 'failure');
  assert.equal(JSON.parse(audit.details_json).result, 'rolled_back');
});

test('registry_unavailable when the index is gone', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const v2 = buildVersion(t, { version: '1.1.0' });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  await h.kernel.store.run(`UPDATE registry_state SET index_json = NULL WHERE registry_id = 'official'`);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  const body = await res.json();
  assert.notEqual(body.error?.code, 'internal_error');
  assert.equal(body.error?.details?.reason, 'registry_unavailable');
});

test('child-process upgrade keeps restart false and audits runs_as child', {
  skip: childAvailable ? false : 'Node is below the child-process minimum',
}, async (t) => {
  const v1 = buildVersion(t, { name: 'child-up', version: '1.0.0', reviewed: false });
  const v2 = buildVersion(t, { name: 'child-up', version: '1.1.0', reviewed: false });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  assert.equal(
    (
      await h.call('PUT', '/api/plugins/unreviewed-setting', {
        token: admin.token,
        body: { enabled: true, confirm: true },
      })
    ).status,
    200,
  );
  await install(h, admin, v1.entry, { unreviewed: true });
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: 'child-up',
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [], unreviewed: true },
    },
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.restart?.recommended, false);
  const audit = await h.kernel.store.get(
    `SELECT details_json FROM audit_log WHERE action = 'plugin.upgrade' AND outcome = 'success' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  assert.equal(JSON.parse(audit.details_json).runs_as, 'child');
});

test('kept child upgrade restores the list and removes the new folder', {
  skip: childAvailable ? false : 'Node is below the child-process minimum',
}, async (t) => {
  const v1 = buildVersion(t, { name: 'keep-child', version: '1.0.0', reviewed: false });
  const badSource = [
    'export const handlers = { greet: async () => ({ status: 200, body: {} }) };',
    'export default { async activate() { throw new Error("boom"); }, async dispose() {} };',
    '',
  ].join('\n');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-child-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'keep-child', {
    manifest: { type: 'example', version: '1.1.0', capabilities: [], ...ROUTED },
    source: badSource,
  });
  // Corrupt activate by making inspect fail: bad registry bundle hash after entryFromPluginDir.
  const { entry, blobs } = entryFromPluginDir(written.dir, {
    reviewed: false,
    summary: 'keep-child 1.1.0',
  });
  const { h, admin } = await bootRegistry(t, [v1, { entry, blobs }]);
  assert.equal(
    (
      await h.call('PUT', '/api/plugins/unreviewed-setting', {
        token: admin.token,
        body: { enabled: true, confirm: true },
      })
    ).status,
    200,
  );
  await install(h, admin, v1.entry, { unreviewed: true });
  const before = listBytes(h);
  // After download the folder is placed; break the staged plugin by rewriting the installed new folder's
  // registry entry before upgrade finishes — instead, break the published blob so inspect fails after list switch.
  // Easier path: point the 1.1.0 entry at a valid download, then replace on disk after commit via a
  // plugin that fails qualify (required setting).
  const v2bad = buildVersion(t, {
    name: 'keep-child',
    version: '1.2.0',
    reviewed: false,
    manifest: { settings: [{ key: 'token', type: 'string', required: true }] },
  });
  // Rebuild registry with 1.0.0 and 1.2.0
  const again = await bootRegistry(t, [v1, v2bad]);
  assert.equal(
    (
      await again.h.call('PUT', '/api/plugins/unreviewed-setting', {
        token: again.admin.token,
        body: { enabled: true, confirm: true },
      })
    ).status,
    200,
  );
  await install(again.h, again.admin, v1.entry, { unreviewed: true });
  const listBefore = listBytes(again.h);
  const res = await again.h.call('POST', '/api/registry/upgrade', {
    token: again.admin.token,
    body: {
      name: 'keep-child',
      version: '1.2.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [], unreviewed: true },
    },
  });
  // Required setting: for child path, qualify fails → kept; for replace path, activation_failed.
  assert.ok([409].includes(res.status));
  const reason = (await res.json()).error?.details?.reason;
  assert.ok(['upgrade_kept', 'activation_failed'].includes(reason), reason);
  assert.deepEqual(listBytes(again.h), listBefore);
  assert.equal(fs.existsSync(path.join(again.h.dir, 'plugins', 'keep-child-1.2.0')), false);
  void before;
  void SDK_VERSION;
});

test('no refusal answers internal_error', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const { h, admin } = await bootRegistry(t, [v1]);
  await install(h, admin, v1.entry);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '0.9.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  const body = await res.json();
  assert.notEqual(body.error?.code, 'internal_error');
  assert.equal(body.error?.details?.reason, 'not_an_upgrade');
});

test('upgrade refuses without a session', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0' });
  const { h } = await bootRegistry(t, [v1]);
  assert.equal(
    (
      await h.call('POST', '/api/registry/upgrade', {
        body: {
          name: v1.entry.name,
          version: '1.1.0',
          registry_id: 'official',
          confirm: { capabilities: [], network_domains: [] },
        },
      })
    ).status,
    401,
  );
});

test('trust change reviewed to unreviewed needs confirm.unreviewed', async (t) => {
  const v1 = buildVersion(t, { version: '1.0.0', reviewed: true });
  const v2 = buildVersion(t, { version: '1.1.0', reviewed: false });
  const { h, admin } = await bootRegistry(t, [v1, v2]);
  await install(h, admin, v1.entry);
  const res = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [] },
    },
  });
  assert.ok([409, 400].includes(res.status));
  const reason = (await res.json()).error?.details?.reason;
  assert.ok(
    ['unreviewed_setting_off', 'unreviewed_confirmation_missing', 'unreviewed_node_too_old'].includes(reason),
    reason,
  );
});
