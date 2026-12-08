import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture, pair, sign } from './fixtures.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function snapshotData(dir) {
  const plugins = path.join(dir, 'plugins');
  const list = path.join(dir, 'plugins.json');
  const walk = (root) => {
    if (!fs.existsSync(root)) return [];
    const out = [];
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) out.push(...walk(full).map((item) => path.join(entry.name, item)));
      else out.push(entry.name);
    }
    return out.sort();
  };
  return {
    list: fs.existsSync(list) ? fs.readFileSync(list, 'utf8') : '',
    files: walk(plugins).filter((name) => !name.startsWith('.incoming-')),
    incoming: walk(plugins).filter((name) => name.startsWith('.incoming-') || name.includes('.incoming-')),
  };
}

function buildPlugin(t, { name = 'widget-x', version = '1.0.0', reviewed = true, manifest = {}, authorKey } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED, ...manifest },
    source: pluginSource(name),
  });
  return entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` }, authorKey);
}

async function bootWorld(t, { entry, blobs, extraPlugins = [], revoked = [] }) {
  const now = new Date();
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const expires = new Date(now.getTime() + 14 * 86400_000).toISOString();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: [entry, ...extraPlugins],
    blobs,
    revoked,
    now,
    issued_at: issued,
    expires_at: expires,
    not_before: issued,
    cert_expires_at: new Date(now.getTime() + 90 * 86400_000).toISOString(),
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
  assert.equal((await refreshed.json()).status, 'ok');
  return { h, admin, fx };
}

async function install(h, admin, entry, confirm = {}) {
  const response = await h.call('POST', '/api/registry/install', {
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
  const body = await response.json();
  return { status: response.status, body };
}

test('changed blob bytes are refused as bundle_hash_mismatch with no leftover state', async (t) => {
  const built = buildPlugin(t);
  const { h, admin, fx } = await bootWorld(t, built);
  const before = snapshotData(h.dir);
  const hash = built.entry.files[0].sha256;
  const corrupted = Buffer.from(fx.blobs.get(hash));
  corrupted[0] = (corrupted[0] + 1) % 256;
  fx.setBlob(hash, corrupted);
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'bundle_hash_mismatch');
  assert.deepEqual(snapshotData(h.dir), before);
  const installs = await h.kernel.store.all('SELECT plugin FROM plugin_installs', []);
  assert.equal(installs.length, 0);
});

test('blob length mismatch is refused as bundle_hash_mismatch', async (t) => {
  const built = buildPlugin(t);
  const { h, admin, fx } = await bootWorld(t, built);
  const before = snapshotData(h.dir);
  const hash = built.entry.files[0].sha256;
  fx.setBlob(hash, Buffer.concat([fx.blobs.get(hash), Buffer.from('x')]));
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'bundle_hash_mismatch');
  assert.deepEqual(snapshotData(h.dir), before);
});

async function injectBadFiles(h, entry, badPath) {
  const row = await h.kernel.store.get(`SELECT index_json FROM registry_state WHERE registry_id = 'official'`, []);
  const index = JSON.parse(row.index_json);
  const plugin = index.plugins.find((item) => item.name === entry.name && item.version === entry.version);
  plugin.files = [...plugin.files, { path: badPath, sha256: 'c'.repeat(64), bytes: 2 }];
  await h.kernel.store.run(`UPDATE registry_state SET index_json = ? WHERE registry_id = 'official'`, [
    JSON.stringify(index),
  ]);
}

test('forbidden file paths are refused as file_not_allowed before download', async (t) => {
  const built = buildPlugin(t);
  const { h, admin, fx } = await bootWorld(t, built);
  await injectBadFiles(h, built.entry, 'package.json');
  fx.resetBlobHits();
  const before = snapshotData(h.dir);
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'file_not_allowed');
  assert.equal(fx.blobHits(), 0);
  assert.deepEqual(snapshotData(h.dir), before);
});

for (const badPath of ['package-lock.json', 'node_modules/x.mjs', '.env', 'run.sh', 'a/../b.mjs']) {
  test(`forbidden path ${badPath} is refused as file_not_allowed`, async (t) => {
    const built = buildPlugin(t);
    const { h, admin, fx } = await bootWorld(t, built);
    await injectBadFiles(h, built.entry, badPath);
    fx.resetBlobHits();
    const result = await install(h, admin, built.entry);
    assert.equal(result.status, 409);
    assert.equal(result.body.error.details.reason, 'file_not_allowed');
    assert.equal(fx.blobHits(), 0);
  });
}

test('capability confirmation mismatch is refused as bad_confirmation', async (t) => {
  const _built = buildPlugin(t, {
    manifest: { capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } },
  });
  // Rebuild entry hashes after capability change
  const rebuilt = buildPlugin(t, {
    manifest: { capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } },
  });
  const { h, admin } = await bootWorld(t, rebuilt);
  const before = snapshotData(h.dir);
  const result = await install(h, admin, rebuilt.entry, { capabilities: [], network_domains: ['api.example.test'] });
  assert.equal(result.status, 400);
  assert.equal(result.body.error.details.reason, 'bad_confirmation');
  assert.deepEqual(snapshotData(h.dir), before);
});

test('incompatible sdk is refused before download', async (t) => {
  const built = buildPlugin(t);
  built.entry.sdk = '^99.0.0';
  // Keep signed index consistent by resigning through fixture rebuild
  const { h, admin, fx } = await bootWorld(t, built);
  fx.resetBlobHits();
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'incompatible_sdk');
  assert.equal(fx.blobHits(), 0);
});

test('already installed is refused', async (t) => {
  const built = buildPlugin(t);
  const { h, admin } = await bootWorld(t, built);
  const first = await install(h, admin, built.entry);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const second = await install(h, admin, built.entry);
  assert.equal(second.status, 409);
  assert.equal(second.body.error.details.reason, 'already_installed');
});

test('official name is refused', async (t) => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'catalog', {
    manifest: { type: 'example', version: '1.0.0', capabilities: [], ...ROUTED },
    source: pluginSource('catalog'),
  });
  const built = entryFromPluginDir(written.dir, { reviewed: true, summary: 'catalog summary' });
  const now = new Date();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: [built.entry],
    blobs: built.blobs,
    now,
    issued_at: new Date(now.getTime() - 86400_000).toISOString(),
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    not_before: new Date(now.getTime() - 86400_000).toISOString(),
    cert_expires_at: new Date(now.getTime() + 90 * 86400_000).toISOString(),
  });
  const h = await bootMixed(t, {
    image: [{ name: 'catalog', trust: 'official', manifest: { type: 'example', capabilities: [] } }],
    env: { ...variable('GATE_DRAIN_MS', '500') },
    registryFetch: fx.fetchBytes,
    registryRootKeys: fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  assert.equal(
    (await (await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).json()).status,
    'ok',
  );
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'official_name');
});

test('unreviewed with setting off is refused', async (t) => {
  const built = buildPlugin(t, { reviewed: false });
  const { h, admin } = await bootWorld(t, built);
  const result = await install(h, admin, built.entry, { unreviewed: true });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'unreviewed_setting_off');
});

test('unreviewed without confirm.unreviewed is refused as unreviewed_confirmation_missing', async (t) => {
  const built = buildPlugin(t, { reviewed: false });
  const { h, admin } = await bootWorld(t, built);
  const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  assert.equal(enabled.status, 200, await enabled.text());
  const result = await install(h, admin, built.entry, { unreviewed: false });
  assert.equal(result.status, 400);
  assert.equal(result.body.error.details.reason, 'unreviewed_confirmation_missing');
});

test('unreviewed installs with confirmation and setting on', async (t) => {
  const built = buildPlugin(t, { reviewed: false });
  const { h, admin } = await bootWorld(t, built);
  const enabled = await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  assert.equal(enabled.status, 200, await enabled.text());
  const result = await install(h, admin, built.entry, { unreviewed: true });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  assert.equal(list.find((item) => item.name === built.entry.name).trust, 'unreviewed');
});

test('invalid author signature is refused', async (t) => {
  const key = pair();
  const built = buildPlugin(t, { authorKey: key });
  built.entry.author.signature = sign(Buffer.from('wrong'), key.privateKey);
  const { h, admin } = await bootWorld(t, built);
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'bad_author_signature');
});

test('valid author signature records author_verified', async (t) => {
  const key = pair();
  const built = buildPlugin(t, { authorKey: key });
  const { h, admin } = await bootWorld(t, built);
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  const row = await h.kernel.store.get(`SELECT author_verified, author_key_id FROM plugin_installs WHERE plugin = ?`, [
    built.entry.name,
  ]);
  assert.equal(row.author_verified, 1);
  assert.equal(row.author_key_id, 'author-test');
});

test('revoked version is refused', async (t) => {
  const built = buildPlugin(t);
  const { h, admin } = await bootWorld(t, {
    ...built,
    revoked: [
      {
        name: built.entry.name,
        version: built.entry.version,
        critical: true,
        reason: 'security',
        revoked_at: new Date().toISOString(),
      },
    ],
  });
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'revoked');
});

test('activation failure rolls back folder, list and record', async (t) => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'boom-x', {
    manifest: {
      type: 'example',
      version: '1.0.0',
      capabilities: [],
      settings: [{ key: 'must', type: 'string', label: 'Must', required: true }],
      ...ROUTED,
    },
    source: pluginSource('boom-x'),
  });
  const built = entryFromPluginDir(written.dir, { reviewed: true, summary: 'boom summary' });
  const { h, admin } = await bootWorld(t, built);
  const before = snapshotData(h.dir);
  const result = await install(h, admin, built.entry);
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'activation_failed');
  const after = snapshotData(h.dir);
  assert.deepEqual(after.files, before.files);
  assert.equal(after.list.trim(), before.list.trim());
  assert.equal(after.incoming.length, 0);
  assert.equal((await h.kernel.store.all('SELECT plugin FROM plugin_installs', [])).length, 0);
  assert.equal((await h.call('GET', '/health/live')).status, 200);
});

test('parallel installs give one install_busy', async (t) => {
  const a = buildPlugin(t, { name: 'alpha-x', version: '1.0.0' });
  const b = buildPlugin(t, { name: 'beta-x', version: '1.0.0' });
  const blobs = new Map([...a.blobs, ...b.blobs]);
  const { h, admin } = await bootWorld(t, { entry: a.entry, blobs, extraPlugins: [b.entry] });
  const first = h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: a.entry.name,
      version: a.entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  const second = h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: b.entry.name,
      version: b.entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  const results = await Promise.all([first, second]);
  const bodies = await Promise.all(
    results.map(async (response) => ({ status: response.status, body: await response.json() })),
  );
  const statuses = bodies.map((item) => item.status).sort();
  assert.ok(statuses.includes(200) || statuses.includes(409));
  assert.ok(bodies.some((item) => item.body.error?.details?.reason === 'install_busy' || item.status === 200));
  const busy = bodies.filter((item) => item.body.error?.details?.reason === 'install_busy');
  assert.equal(busy.length, 1);
});

test('entry_mismatch when capabilities differ from the index', async (t) => {
  const built = buildPlugin(t);
  // Corrupt the staged comparison by changing the index capabilities after building blobs from disk
  built.entry.capabilities = ['network:fetch'];
  const { h, admin } = await bootWorld(t, built);
  const result = await install(h, admin, built.entry, {
    capabilities: ['network:fetch'],
    network_domains: [],
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.error.details.reason, 'entry_mismatch');
});

test('missing dependency confirmation is refused as bad_confirmation', async (t) => {
  const dep = buildPlugin(t, { name: 'tax-x', version: '1.0.0' });
  const target = buildPlugin(t, {
    name: 'pay-x',
    version: '1.0.0',
    manifest: { dependencies: [{ plugin: 'tax-x', range: '^1.0.0' }] },
  });
  target.entry.dependencies = [{ plugin: 'tax-x', range: '^1.0.0' }];
  const blobs = new Map([...dep.blobs, ...target.blobs]);
  const { h, admin } = await bootWorld(t, { entry: target.entry, blobs, extraPlugins: [dep.entry] });
  const result = await install(h, admin, target.entry, { dependencies: [] });
  assert.equal(result.status, 400);
  assert.equal(result.body.error.details.reason, 'bad_confirmation');
});

test('repeated install call after success changes nothing further', async (t) => {
  const built = buildPlugin(t);
  const { h, admin } = await bootWorld(t, built);
  assert.equal((await install(h, admin, built.entry)).status, 200);
  const after = snapshotData(h.dir);
  const again = await install(h, admin, built.entry);
  assert.equal(again.status, 409);
  assert.equal(again.body.error.details.reason, 'already_installed');
  assert.deepEqual(snapshotData(h.dir), after);
});

test('no refusal answers internal_error', async (t) => {
  const built = buildPlugin(t);
  const { h, admin } = await bootWorld(t, built);
  await injectBadFiles(h, built.entry, 'package.json');
  const result = await install(h, admin, built.entry);
  assert.notEqual(result.body.error?.code, 'internal_error');
  assert.ok(result.body.error?.details?.reason);
});
