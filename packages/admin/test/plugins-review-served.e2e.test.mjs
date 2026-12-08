import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '../../contracts/src/brand/registry.mjs';
import { packBundle } from '../../contracts/src/registry/bundle-file.mjs';
import { adminSession, variable } from '../../runtime/test/kernel/helpers.mjs';
import { writePlugin } from '../../runtime/test/loader/helpers.mjs';
import { bootMixed } from '../../runtime/test/plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from '../../runtime/test/registry/fixtures.mjs';
import { createApi } from '../src/lib/api.ts';
import { loadInstalled } from '../src/pages/plugins/api.ts';
import {
  checkUpload,
  getReview,
  getUpgradeReview,
  idempotencyKey,
  install,
  installUpload,
  upgrade,
} from '../src/pages/plugins-review/api.ts';
import { canSubmit, confirmFrom, errorKeyFor, gateOf, viewOf } from '../src/pages/plugins-review/model.ts';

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

function buildInstallable(t, { name, version = '1.0.0', reviewed = true, manifest = {} } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-review-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...routed(name), ...manifest },
    source: greetSource(),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` });
  return { entry, blobs, dir: written.dir };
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

function apiClient(h, token) {
  return createApi({
    apiBase: `http://127.0.0.1:${h.kernel.address.port}`,
    getToken: () => token,
    fetchImpl: async (url, init = {}) => {
      const parsed = new URL(url);
      const method = init.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init.headers ?? {}).entries());
      const body = init.body ? JSON.parse(init.body) : undefined;
      const res = await h.call(method, `${parsed.pathname}${parsed.search}`, {
        token: headers.authorization?.replace(/^Bearer\s+/i, '') ?? token,
        headers,
        ...(body === undefined ? {} : { body }),
      });
      const text = await res.text();
      return new Response(text, { status: res.status, headers: { 'content-type': 'application/json' } });
    },
  });
}

function walkPluginFiles(dir) {
  /** @type {Array<{ path: string, bytes: Buffer }>} */
  const out = [];
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, rel);
      else out.push({ path: rel.split(path.sep).join('/'), bytes: fs.readFileSync(full) });
    }
  };
  walk(dir, '');
  return out;
}

test('review and install one reviewed plugin from the fixture registry through api and model', async (t) => {
  const dep = buildInstallable(t, { name: 'tax-review', version: '1.0.0' });
  const target = buildInstallable(t, {
    name: 'pay-review',
    version: '1.0.0',
    manifest: {
      capabilities: ['events:emit'],
      dependencies: [{ plugin: 'tax-review', range: '^1.0.0' }],
    },
  });
  const { h, admin } = await bootWithPlugins(t, [dep, target]);
  const api = apiClient(h, admin.token);
  const signal = AbortSignal.timeout(30_000);

  const review = await getReview(api, 'official', target.entry.name, target.entry.version, signal);
  const view = viewOf(review);
  assert.ok(view.capabilities.some((cap) => cap.id === 'events:emit'));
  assert.ok(view.capabilities.every((cap) => typeof cap.labelKey === 'string'));
  assert.ok(review.dependencies.some((item) => item.name === 'tax-review' && item.state === 'will_install'));
  assert.match(view.fullHash, /^[0-9a-f]{64}$/);

  const confirm = confirmFrom(review, false);
  assert.deepEqual(confirm.capabilities, [...review.confirm_required.capabilities]);
  const answer = await install(
    api,
    {
      registry_id: 'official',
      name: target.entry.name,
      version: target.entry.version,
      confirm,
    },
    idempotencyKey(),
    signal,
  );
  assert.equal(answer.state, 'active');
  const loaded = await loadInstalled(api, signal);
  assert.ok(loaded.installs.some((item) => item.name === target.entry.name));
});

test('unreviewed fixture plugin needs the tick; with the tick it installs', async (t) => {
  const built = buildInstallable(t, { name: 'unreviewed-review', reviewed: false });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: admin.token,
    body: { enabled: true, confirm: true },
  });
  const api = apiClient(h, admin.token);
  const signal = AbortSignal.timeout(30_000);
  const review = await getReview(api, 'official', built.entry.name, built.entry.version, signal);
  assert.equal(review.confirm_required.unreviewed, true);
  assert.equal(canSubmit(review, false, false), false);
  assert.equal(canSubmit(review, true, false), true);
  const answer = await install(
    api,
    {
      registry_id: 'official',
      name: built.entry.name,
      version: built.entry.version,
      confirm: confirmFrom(review, true),
    },
    idempotencyKey(),
    signal,
  );
  assert.equal(answer.state, 'active');
  const loaded = await loadInstalled(api, signal);
  const row = loaded.installs.find((item) => item.name === built.entry.name);
  assert.equal(row?.trust ?? (row?.reviewed ? 'reviewed' : 'unreviewed'), 'unreviewed');
});

test('setting off: gateOf says setting_off and install answers unreviewed_setting_off', async (t) => {
  const built = buildInstallable(t, { name: 'setting-off-review', reviewed: false });
  const { h, admin } = await bootWithPlugins(t, [built]);
  const api = apiClient(h, admin.token);
  const signal = AbortSignal.timeout(30_000);
  const review = await getReview(api, 'official', built.entry.name, built.entry.version, signal);
  const gate = gateOf(review);
  assert.equal(gate.kind, 'blocked');
  if (gate.kind === 'blocked') assert.equal(gate.reason, 'setting_off');
  try {
    await install(
      api,
      {
        registry_id: 'official',
        name: built.entry.name,
        version: built.entry.version,
        confirm: confirmFrom(review, true),
      },
      idempotencyKey(),
      signal,
    );
    assert.fail('expected refusal');
  } catch (error) {
    assert.equal(error.status, 409);
    assert.equal(error.code, 'conflict');
    assert.equal(error.details?.reason, 'unreviewed_setting_off');
    assert.notEqual(error.code, 'internal_error');
  }
});

test('hash mismatch: install answers bundle_hash_mismatch and plugins folder is unchanged', async (t) => {
  const built = buildInstallable(t, { name: 'hash-mismatch-review' });
  const { h, admin, fx } = await bootWithPlugins(t, [built]);
  const beforeList = fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8');
  const hash = built.entry.files[0].sha256;
  const corrupted = Buffer.from(fx.blobs.get(hash));
  corrupted[0] = (corrupted[0] + 1) % 256;
  fx.setBlob(hash, corrupted);
  const api = apiClient(h, admin.token);
  const signal = AbortSignal.timeout(30_000);
  const review = await getReview(api, 'official', built.entry.name, built.entry.version, signal);
  try {
    await install(
      api,
      {
        registry_id: 'official',
        name: built.entry.name,
        version: built.entry.version,
        confirm: confirmFrom(review, false),
      },
      idempotencyKey(),
      signal,
    );
    assert.fail('expected hash mismatch');
  } catch (error) {
    assert.equal(error.status, 409);
    assert.equal(error.details?.reason, 'bundle_hash_mismatch');
    assert.equal(errorKeyFor(error.details?.reason), 'ui.pluginsReview.error.hash_mismatch');
    assert.notEqual(error.code, 'internal_error');
  }
  assert.equal(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'), beforeList);
});

test('upgrade: newer version marks an added permission and upgrades with confirmation', async (t) => {
  const v1 = buildInstallable(t, { name: 'upgrade-review', version: '1.0.0' });
  const v2 = buildInstallable(t, {
    name: 'upgrade-review',
    version: '1.1.0',
    manifest: { capabilities: ['network:fetch'], network: { domains: ['api.example.test'] } },
  });
  const { h, admin } = await bootWithPlugins(t, [v1, v2]);
  const api = apiClient(h, admin.token);
  const signal = AbortSignal.timeout(30_000);
  const firstReview = await getReview(api, 'official', v1.entry.name, v1.entry.version, signal);
  await install(
    api,
    {
      registry_id: 'official',
      name: v1.entry.name,
      version: v1.entry.version,
      confirm: confirmFrom(firstReview, false),
    },
    idempotencyKey(),
    signal,
  );
  const upgradeReview = await getUpgradeReview(api, v1.entry.name, signal);
  assert.ok(upgradeReview.capability_change?.added?.includes('network:fetch'));
  const view = viewOf(upgradeReview);
  assert.equal(view.capabilities.find((cap) => cap.id === 'network:fetch')?.isNew, true);
  const answer = await upgrade(
    api,
    {
      name: v1.entry.name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: confirmFrom(upgradeReview, false),
    },
    idempotencyKey(),
    signal,
  );
  assert.equal(answer.state, 'active');
  assert.equal(answer.version, '1.1.0');
  const loaded = await loadInstalled(api, signal);
  assert.equal(loaded.installs.find((item) => item.name === v1.entry.name)?.version, '1.1.0');
});

test('upload: check and install an unreviewed bundle; a changed byte is refused', async (t) => {
  const built = buildInstallable(t, { name: 'upload-review', reviewed: false });
  const files = walkPluginFiles(built.dir);
  const packed = packBundle(files);
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
  });
  const adminUser = await adminSession(h);
  await h.call('PUT', '/api/plugins/unreviewed-setting', {
    token: adminUser.token,
    body: { enabled: true, confirm: true },
  });
  const api = apiClient(h, adminUser.token);
  const signal = AbortSignal.timeout(30_000);
  const fileBase64 = Buffer.from(packed).toString('base64');
  const review = await checkUpload(api, fileBase64, signal);
  assert.equal(review.source?.kind, 'upload');
  assert.equal(review.reviewed, false);
  const answer = await installUpload(
    api,
    { file_base64: fileBase64, confirm: confirmFrom(review, true) },
    idempotencyKey(),
    signal,
  );
  assert.equal(answer.state, 'active');
  const loaded = await loadInstalled(api, signal);
  const row = loaded.installs.find((item) => item.name === built.entry.name);
  assert.equal(row?.trust ?? (row?.reviewed ? 'reviewed' : 'unreviewed'), 'unreviewed');

  const bad = Buffer.from(packed);
  bad[bad.length - 1] = (bad[bad.length - 1] + 1) % 256;
  const badReview = await checkUpload(api, Buffer.from(bad).toString('base64'), signal);
  assert.ok(badReview.blocked);
  assert.ok(badReview.blocked.reason || badReview.blocked.code || badReview.blocked.message);
  assert.notEqual(badReview.blocked?.code, 'internal_error');
  assert.notEqual(badReview.blocked?.reason, 'internal_error');
});
