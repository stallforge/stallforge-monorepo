import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { physicalTable } from '../../src/loader/tables.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture, pair } from './fixtures.mjs';
import { changedPaths, snapshotTree, writeEvidence } from './support/evidence-writer.mjs';
import { createChildProbe, createWriteProbe } from './support/write-probe.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};
const TABLES = {
  tables: [{ name: 'notes', columns: [{ name: 'body', type: 'text', nullable: false }], unique: [], indexes: [] }],
};
const CAPABLE = { capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } };

const evidence = {
  happy: [],
  refusals: [],
  writes_before_verify: 0,
  install_scripts_run: 0,
  detach: { data_kept: false },
  revocation: { critical_auto_disabled: false },
  install_ms: 0,
  bundle_kb: 0,
};
let evidenceComplete = false;
let happyDone = false;

function buildPlugin(t, { name = 'widget-x', version = '1.0.0', reviewed = true, manifest = {} } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-flow-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED, ...manifest },
    source: pluginSource(name),
  });
  return entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` });
}

async function boot(t, { entry, blobs, fixture = {}, rootKeys, refresh = true }) {
  const now = new Date();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: [entry],
    blobs,
    now,
    issued_at: new Date(now.getTime() - 2 * 86400_000).toISOString(),
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    not_before: new Date(now.getTime() - 2 * 86400_000).toISOString(),
    cert_expires_at: new Date(now.getTime() + 90 * 86400_000).toISOString(),
    ...fixture,
  });
  const requested = [];
  const spy = async (request) => {
    requested.push(request.url);
    return fx.fetchBytes(request);
  };
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
    registryFetch: spy,
    registryRootKeys: rootKeys ?? fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  let state = null;
  if (refresh) {
    const res = await h.call('POST', '/api/registries/official/refresh', { token: admin.token });
    state = await res.json();
  }
  return { h, admin, fx, requested, state };
}

function installBody(entry, confirm = {}) {
  return {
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
  };
}

async function install(h, admin, entry, confirm) {
  const res = await h.call('POST', '/api/registry/install', { token: admin.token, body: installBody(entry, confirm) });
  return { status: res.status, body: await res.json() };
}

function listFile(h) {
  const file = path.join(h.dir, 'plugins.json');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
}

async function installCount(h) {
  return (await h.kernel.store.all('SELECT plugin FROM plugin_installs', [])).length;
}

after(() => {
  if (!evidenceComplete) return;
  writeEvidence('11', evidence);
});

test('the whole flow goes from the signed index to an active plugin in seven proved steps', async (t) => {
  const childProbe = createChildProbe();
  const built = buildPlugin(t, { manifest: { ...CAPABLE, ...TABLES } });
  const { entry, blobs } = built;
  const { h, admin, fx, requested, state } = await boot(t, { entry, blobs });
  const pluginsDir = path.join(h.dir, 'plugins');
  const writeProbe = createWriteProbe({ roots: [pluginsDir, path.join(h.dir, 'plugins.json')] });
  t.after(() => {
    writeProbe.stop();
    childProbe.stop();
  });
  const step = (name, passed) => evidence.happy.push({ step: name, passed: Boolean(passed) });

  step(
    'index_fetched',
    requested.some((url) => url === `${fx.baseUrl}index.json`) &&
      requested.some((url) => url === `${fx.baseUrl}index.json.sig`),
  );
  step('index_verified', state.status === 'ok' && state.index_version === fx.index.version);

  const reviewRes = await h.call('GET', `/api/registry/review/official/${entry.name}/${entry.version}`, {
    token: admin.token,
  });
  const review = await reviewRes.json();
  step(
    'capabilities_reviewed',
    reviewRes.status === 200 &&
      JSON.stringify(review.capabilities) === JSON.stringify(entry.capabilities) &&
      JSON.stringify(review.confirm_required.capabilities) === JSON.stringify(review.capabilities),
  );

  writeProbe.start();
  childProbe.start();
  const blobsBefore = fx.blobHits();
  const started = performance.now();
  const result = await install(h, admin, entry, {
    capabilities: review.confirm_required.capabilities,
    network_domains: review.confirm_required.network_domains,
  });
  evidence.install_ms = Math.round(performance.now() - started);
  childProbe.stop();
  const writesDuringInstall = writeProbe.count();
  writeProbe.stop();
  assert.equal(result.status, 200, JSON.stringify(result.body));

  const blobRequests = requested.filter((url) => url.includes('/blobs/'));
  const allowed = new Set([
    `${fx.baseUrl}index.json`,
    `${fx.baseUrl}index.json.sig`,
    `${fx.baseUrl}signing-key.json`,
    `${fx.baseUrl}signing-key.json.sig`,
    ...entry.files.map((file) => `${fx.baseUrl}blobs/${file.sha256}`),
  ]);
  step(
    'bundle_fetched',
    fx.blobHits() - blobsBefore === entry.files.length &&
      blobRequests.length === entry.files.length &&
      requested.every((url) => allowed.has(url)),
  );

  const row = await h.kernel.store.get(`SELECT bundle_sha256 FROM plugin_installs WHERE plugin = ? AND version = ?`, [
    entry.name,
    entry.version,
  ]);
  step('bundle_verified', row?.bundle_sha256 === entry.bundle.sha256);

  const listEntry = JSON.parse(listFile(h)).find((item) => item.name === entry.name);
  const audit = await h.kernel.store.get(
    `SELECT outcome FROM audit_log WHERE action = 'plugin.install' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  step(
    'installed',
    fs.existsSync(path.join(pluginsDir, `${entry.name}-${entry.version}`, 'plugin.json')) &&
      listEntry?.trust === 'reviewed' &&
      row &&
      audit?.outcome === 'success',
  );

  const probe = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  step('activated', result.body.state === 'active' && probe.status === 200 && (await probe.json()).hello === 'world');

  assert.equal(evidence.happy.length, 7);
  for (const item of evidence.happy) assert.equal(item.passed, true, `step ${item.step} failed`);

  evidence.install_scripts_run = childProbe.count();
  assert.equal(evidence.install_scripts_run, 0);
  assert.ok(writesDuringInstall > 0, 'the probe must see the install writes, or it proves nothing');
  evidence.bundle_kb = Math.round((entry.files.reduce((sum, file) => sum + file.bytes, 0) / 1024) * 10) / 10;

  const physical = physicalTable(entry.name, 'notes');
  await h.kernel.store.run(
    `INSERT INTO ${physical} (id, scope_key, tenant_id, store_id, version, created_at, updated_at, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ['n1', 'store:t1:s1', 't1', 's1', 1, '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z', 'hello'],
  );
  const detached = await h.call('POST', '/api/registry/detach', { token: admin.token, body: { name: entry.name } });
  assert.equal(detached.status, 200, await detached.text());
  const kept = await h.kernel.store.get(`SELECT body FROM ${physical} WHERE id = ?`, ['n1']);
  const gone = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  assert.equal(kept?.body, 'hello');
  assert.equal(gone.status, 404);
  const attached = await h.call('POST', '/api/registry/attach', { token: admin.token, body: { name: entry.name } });
  assert.equal(attached.status, 200, await attached.text());
  assert.equal((await h.kernel.store.get(`SELECT body FROM ${physical} WHERE id = ?`, ['n1']))?.body, 'hello');
  assert.equal((await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token })).status, 200);
  evidence.detach.data_kept = true;

  const later = new Date();
  fx.resignIndex({
    ...fx.index,
    version: fx.index.version + 1,
    issued_at: new Date(later.getTime() - 3600_000).toISOString(),
    expires_at: new Date(later.getTime() + 14 * 86400_000).toISOString(),
    revoked: [
      {
        name: entry.name,
        version: entry.version,
        critical: true,
        reason: 'security fix',
        revoked_at: later.toISOString(),
      },
    ],
  });
  await h.kernel.services.housekeeping.registryRefresh();
  const after = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  const disabled = JSON.parse(listFile(h)).find((item) => item.name === entry.name);
  const revokeAudit = await h.kernel.store.get(`SELECT id FROM audit_log WHERE action = 'plugin.revoked' LIMIT 1`, []);
  const notices = await (await h.call('GET', '/api/registry/notices', { token: admin.token })).json();
  const noticed = notices.notices.some((n) => n.plugin === entry.name && n.code === 'revoked_critical');
  assert.notEqual(after.status, 200);
  assert.equal(disabled?.enabled, false);
  assert.ok(revokeAudit);
  assert.ok(noticed);
  evidence.revocation.critical_auto_disabled = true;
  happyDone = true;
});

const FLIP = (bytes, at = 0) => {
  const copy = Buffer.from(bytes);
  copy[at] = (copy[at] + 1) % 256;
  return copy;
};

async function attempt(
  t,
  name,
  { plugin = {}, mutate, stagedCheck = false, fixture, rootKeys, act, expect, changedBytes = false },
) {
  const built = buildPlugin(t, plugin);
  mutate?.(built);
  const world = await boot(t, { ...built, fixture, rootKeys, refresh: false });
  const { h, admin, fx } = world;
  if (act?.beforeRefresh) await act.beforeRefresh({ ...world, built });
  let refreshState = null;
  if (!act?.skipRefresh) {
    const res = await h.call('POST', '/api/registries/official/refresh', { token: admin.token });
    refreshState = await res.json();
  }
  if (act?.afterRefresh) await act.afterRefresh({ ...world, built, refreshState });

  const pluginsDir = path.join(h.dir, 'plugins');
  // A refusal found by the check on the staged copy may write inside its private incoming folder and
  // roll it back; the probe then watches the final folder and the plugin list, and the tree diff below
  // proves nothing is left behind.
  const watched = stagedCheck ? path.join(pluginsDir, `${built.entry.name}-${built.entry.version}`) : pluginsDir;
  const probe = createWriteProbe({ roots: [watched, path.join(h.dir, 'plugins.json')] });
  t.after(() => probe.stop());
  const treeBefore = snapshotTree(pluginsDir);
  const listBefore = listFile(h);
  const installsBefore = await installCount(h);
  probe.start();
  let outcome = null;
  if (!act?.skipInstall) outcome = await install(h, admin, built.entry, act?.confirm);
  const refusedWrites = probe.count();
  probe.stop();
  const filesWritten =
    changedPaths(treeBefore, snapshotTree(pluginsDir)) +
    (listFile(h) === listBefore ? 0 : 1) +
    ((await installCount(h)) - installsBefore);
  const refused = await expect({ outcome, refreshState, fx, h, built });
  assert.equal(refused, true, `${name} was not refused for the expected reason`);
  assert.equal(filesWritten, 0, `${name} left state behind`);
  if (outcome) assert.notEqual(outcome.body.error?.code, 'internal_error', `${name} answered internal_error`);
  evidence.refusals.push({ case: name, refused, files_written: filesWritten, changed_bytes: changedBytes });
  evidence.writes_before_verify += refusedWrites;
}

const reasonIs =
  (status, code, reason) =>
  ({ outcome }) =>
    outcome.status === status && outcome.body.error?.code === code && outcome.body.error?.details?.reason === reason;
const blobFor = (built, pick) => built.entry.files.find(pick);

test('refusal matrix: every refused attempt leaves the instance untouched', async (t) => {
  await t.test('blob_one_byte_changed', (t) =>
    attempt(t, 'blob_one_byte_changed', {
      changedBytes: true,
      act: {
        beforeRefresh: ({ fx, built }) => {
          const file = blobFor(built, (f) => f.path !== 'plugin.json');
          fx.setBlob(file.sha256, FLIP(fx.blobs.get(file.sha256)));
        },
      },
      expect: reasonIs(409, 'conflict', 'bundle_hash_mismatch'),
    }),
  );
  await t.test('manifest_one_byte_changed', (t) =>
    attempt(t, 'manifest_one_byte_changed', {
      changedBytes: true,
      act: {
        beforeRefresh: ({ fx, built }) => {
          const file = blobFor(built, (f) => f.path === 'plugin.json');
          fx.setBlob(file.sha256, FLIP(fx.blobs.get(file.sha256)));
        },
      },
      expect: reasonIs(409, 'conflict', 'bundle_hash_mismatch'),
    }),
  );
  await t.test('entry_file_one_byte_changed', (t) =>
    attempt(t, 'entry_file_one_byte_changed', {
      changedBytes: true,
      act: {
        beforeRefresh: ({ fx, built }) => {
          const file = blobFor(built, (f) => /\.mjs$/.test(f.path));
          fx.setBlob(file.sha256, FLIP(fx.blobs.get(file.sha256), 1));
        },
      },
      expect: reasonIs(409, 'conflict', 'bundle_hash_mismatch'),
    }),
  );
  await t.test('blob_too_short', (t) =>
    attempt(t, 'blob_too_short', {
      act: {
        beforeRefresh: ({ fx, built }) => {
          const file = built.entry.files[0];
          fx.setBlob(file.sha256, fx.blobs.get(file.sha256).subarray(0, -1));
        },
      },
      expect: reasonIs(409, 'conflict', 'bundle_hash_mismatch'),
    }),
  );
  await t.test('index_one_byte_changed', (t) =>
    attempt(t, 'index_one_byte_changed', {
      changedBytes: true,
      act: {
        beforeRefresh: ({ fx }) => fx.setFile('index.json', FLIP(fx.indexBytes, 20)),
        skipInstall: false,
      },
      expect: ({ outcome, refreshState }) => refreshState.status === 'refused' && outcome.status >= 400,
    }),
  );
  await t.test('index_unsigned', (t) =>
    attempt(t, 'index_unsigned', {
      act: { beforeRefresh: ({ fx }) => fx.setFile('index.json.sig', Buffer.alloc(0)) },
      expect: ({ outcome, refreshState }) => refreshState.status === 'refused' && outcome.status >= 400,
    }),
  );
  await t.test('index_wrong_root_key', (t) =>
    attempt(t, 'index_wrong_root_key', {
      rootKeys: [
        { id: 'root-a', public_key: pair().publicBase64, valid_from: '2026-01-01T00:00:00.000Z', valid_until: null },
      ],
      expect: ({ outcome, refreshState }) => refreshState.status === 'refused' && outcome.status >= 400,
    }),
  );
  await t.test('index_expired', (t) =>
    attempt(t, 'index_expired', {
      fixture: { expires_at: '2020-01-01T00:00:00.000Z' },
      expect: ({ outcome, refreshState }) =>
        refreshState.status === 'refused' && refreshState.reason === 'index_expired' && outcome.status >= 400,
    }),
  );
  await t.test('index_older_version', (t) =>
    attempt(t, 'index_older_version', {
      act: {
        afterRefresh: async ({ fx, h, admin }) => {
          fx.resignIndex({ ...fx.index, version: 1 });
          const res = await h.call('POST', '/api/registries/official/refresh', { token: admin.token });
          fx.olderState = await res.json();
        },
        skipInstall: true,
      },
      expect: ({ fx }) => fx.olderState.status === 'refused' && fx.olderState.reason === 'index_older',
    }),
  );
  await t.test('forbidden_package_json', (t) =>
    attempt(t, 'forbidden_package_json', {
      act: {
        afterRefresh: async ({ h, built }) => {
          const row = await h.kernel.store.get(
            `SELECT index_json FROM registry_state WHERE registry_id = 'official'`,
            [],
          );
          const index = JSON.parse(row.index_json);
          const plugin = index.plugins.find((item) => item.name === built.entry.name);
          plugin.files = [...plugin.files, { path: 'package.json', sha256: 'c'.repeat(64), bytes: 2 }];
          await h.kernel.store.run(`UPDATE registry_state SET index_json = ? WHERE registry_id = 'official'`, [
            JSON.stringify(index),
          ]);
        },
      },
      expect: async ({ outcome, fx, h }) =>
        reasonIs(409, 'conflict', 'file_not_allowed')({ outcome }) &&
        fx.blobHits() === 0 &&
        !fs.existsSync(path.join(h.dir, 'plugins', 'install-marker')),
    }),
  );
  await t.test('capability_mismatch', (t) =>
    attempt(t, 'capability_mismatch', {
      stagedCheck: true,
      mutate: (built) => {
        built.entry.capabilities = ['network:fetch'];
      },
      act: { confirm: { capabilities: ['network:fetch'], network_domains: [] } },
      expect: reasonIs(409, 'conflict', 'entry_mismatch'),
    }),
  );
  await t.test('unreviewed_setting_off', (t) =>
    attempt(t, 'unreviewed_setting_off', {
      plugin: { reviewed: false },
      expect: reasonIs(409, 'conflict', 'unreviewed_setting_off'),
    }),
  );
  await t.test('revoked_version', (t) =>
    attempt(t, 'revoked_version', {
      fixture: {
        revoked: [
          {
            name: 'widget-x',
            version: '1.0.0',
            critical: true,
            reason: 'security',
            revoked_at: new Date().toISOString(),
          },
        ],
      },
      expect: reasonIs(409, 'conflict', 'revoked'),
    }),
  );
  await t.test('confirmation_missing_capability', (t) =>
    attempt(t, 'confirmation_missing_capability', {
      plugin: { manifest: CAPABLE },
      act: { confirm: { capabilities: [], network_domains: ['api.example.test'] } },
      expect: reasonIs(400, 'bad_input', 'bad_confirmation'),
    }),
  );
});

test('the matrix has the size and the changed-byte cases the evidence needs', () => {
  const names = evidence.refusals.map((row) => row.case);
  evidenceComplete =
    happyDone && names.length >= 10 && evidence.refusals.filter((row) => row.changed_bytes).length >= 4;
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.length >= 10, `only ${names.length} refusal cases ran`);
  assert.ok(evidence.refusals.filter((row) => row.changed_bytes).length >= 4);
  assert.equal(evidence.writes_before_verify, 0, 'writes_before_verify must stay 0');
});
