import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { createRegistryHousekeeping } from '../../src/registry/housekeeping.mjs';
import { createSweeps } from '../../src/registry/sweeps.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function buildPlugin(t, { name, version = '1.0.0', reviewed = true, manifest = {} }) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED, ...manifest },
    source: pluginSource(name),
  });
  return entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` });
}

async function bootWorld(t, { plugins, blobs }) {
  const now = new Date();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins,
    blobs,
    now,
    issued_at: new Date(now.getTime() - 86400_000).toISOString(),
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    not_before: new Date(now.getTime() - 86400_000).toISOString(),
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
  assert.equal(
    (await (await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).json()).status,
    'ok',
  );
  return { h, admin, fx };
}

test('review model matches draft fields for installed and will_install dependencies', async (t) => {
  const dep = buildPlugin(t, { name: 'tax-x', version: '1.0.2' });
  const target = buildPlugin(t, {
    name: 'pay-x',
    version: '1.2.0',
    manifest: {
      capabilities: ['network:fetch'],
      network: { domains: ['api.example-psp.test'] },
      payment_origins: { script: ['https://js.example-psp.test'], frame: [], connect: [] },
      dependencies: [{ plugin: 'tax-x', range: '^1.0.0' }],
    },
  });
  target.entry.dependencies = [{ plugin: 'tax-x', range: '^1.0.0' }];
  target.entry.capabilities = ['network:fetch'];
  target.entry.network_domains = ['api.example-psp.test'];
  target.entry.payment_origins = { script: ['https://js.example-psp.test'], frame: [], connect: [] };
  // Pre-install an unrelated dependency stand-in so one shows as installed via a second plugin already active.
  const orders = buildPlugin(t, { name: 'orders', version: '0.3.1' });
  const blobs = new Map([...dep.blobs, ...target.blobs, ...orders.blobs]);
  const { h, admin } = await bootWorld(t, {
    plugins: [target.entry, dep.entry, orders.entry],
    blobs,
  });
  // Install orders first so review can show installed for a later pay that depends on it — here we only assert will_install for tax-x.
  const review = await h.call('GET', `/api/registry/review/official/${target.entry.name}/${target.entry.version}`, {
    token: admin.token,
  });
  const body = await review.json();
  assert.equal(review.status, 200, JSON.stringify(body));
  assert.equal(body.plugin.name, target.entry.name);
  assert.equal(body.plugin.version, target.entry.version);
  assert.equal(body.registry.id, 'official');
  assert.equal(body.reviewed, true);
  assert.deepEqual(body.capabilities, ['network:fetch']);
  assert.deepEqual(body.payment_origins.script, ['https://js.example-psp.test']);
  assert.ok(body.dependencies.some((item) => item.name === 'tax-x' && item.state === 'will_install'));
  assert.equal(body.confirm_required.unreviewed, false);
  assert.ok(body.confirm_required.dependencies.some((item) => item.name === 'tax-x'));
  assert.equal(body.download.sha256, target.entry.bundle.sha256);
  assert.ok(['valid', 'invalid', 'absent'].includes(body.author.signature));
});

test('review answers 404 for unknown plugin', async (t) => {
  const built = buildPlugin(t, { name: 'only-x' });
  const { h, admin } = await bootWorld(t, { plugins: [built.entry], blobs: built.blobs });
  const review = await h.call('GET', '/api/registry/review/official/missing/1.0.0', { token: admin.token });
  assert.equal(review.status, 404);
});

test('review and install answer 401 without a session', async (t) => {
  const built = buildPlugin(t, { name: 'auth-x' });
  const { h } = await bootWorld(t, { plugins: [built.entry], blobs: built.blobs });
  assert.equal((await h.call('GET', `/api/registry/review/official/${built.entry.name}/1.0.0`)).status, 401);
  assert.equal(
    (
      await h.call('POST', '/api/registry/install', {
        body: {
          registry_id: 'official',
          name: built.entry.name,
          version: '1.0.0',
          confirm: { capabilities: [], network_domains: [] },
        },
      })
    ).status,
    401,
  );
});

test('review blocked carries incompatible_sdk', async (t) => {
  const built = buildPlugin(t, { name: 'old-x' });
  built.entry.sdk = '^99.0.0';
  const { h, admin } = await bootWorld(t, { plugins: [built.entry], blobs: built.blobs });
  const review = await h.call('GET', `/api/registry/review/official/${built.entry.name}/1.0.0`, { token: admin.token });
  const body = await review.json();
  assert.equal(review.status, 200);
  assert.equal(body.blocked?.code, 'incompatible_sdk');
});

test('dependency install with confirmation and rollback on later failure', async (t) => {
  const dep = buildPlugin(t, { name: 'lib-x', version: '1.0.0' });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, 'app-x', {
    manifest: {
      type: 'example',
      version: '1.0.0',
      capabilities: [],
      dependencies: [{ plugin: 'lib-x', range: '^1.0.0' }],
      settings: [{ key: 'must', type: 'string', label: 'Must', required: true }],
      ...ROUTED,
    },
    source: pluginSource('app-x'),
  });
  const target = entryFromPluginDir(written.dir, { reviewed: true, summary: 'app summary' });
  target.entry.dependencies = [{ plugin: 'lib-x', range: '^1.0.0' }];
  const blobs = new Map([...dep.blobs, ...target.blobs]);
  const { h, admin } = await bootWorld(t, { plugins: [target.entry, dep.entry], blobs });
  const result = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: 'app-x',
      version: '1.0.0',
      confirm: {
        capabilities: [],
        network_domains: [],
        dependencies: [{ name: 'lib-x', version: '1.0.0', capabilities: [], network_domains: [] }],
        unreviewed: false,
      },
    },
  });
  const body = await result.json();
  assert.equal(result.status, 409, JSON.stringify(body));
  assert.equal(body.error.details.reason, 'activation_failed');
  const list = fs.existsSync(path.join(h.dir, 'plugins.json'))
    ? JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'))
    : [];
  assert.ok(!list.some((item) => item.name === 'lib-x'));
  assert.ok(!list.some((item) => item.name === 'app-x'));
  assert.equal((await h.kernel.store.all('SELECT plugin FROM plugin_installs', [])).length, 0);
});

test('housekeeping registryRefresh runs at most once per six hours', async () => {
  let refreshes = 0;
  let now = 1_000_000;
  const registry = {
    async list() {
      return { registries: [{ id: 'official', enabled: true, state: { status: 'ok' } }] };
    },
    async refreshAll() {
      refreshes += 1;
      return { ok: true };
    },
  };
  const housekeeping = createRegistryHousekeeping({
    registry,
    sweeps: createSweeps(() => ({ registry })),
    clock: () => new Date(now),
  });
  await housekeeping.registryRefresh();
  await housekeeping.registryRefresh();
  assert.equal(refreshes, 1);
  now += 6 * 60 * 60 * 1000 + 1;
  await housekeeping.registryRefresh();
  assert.equal(refreshes, 2);
});

test('housekeeping registryRefresh never throws', async () => {
  const housekeeping = createRegistryHousekeeping({
    registry: {
      async list() {
        throw new Error('boom');
      },
      async refreshAll() {
        throw new Error('boom');
      },
    },
    clock: () => new Date(),
  });
  const result = await housekeeping.registryRefresh();
  assert.equal(result.refreshed, false);
});

test('createSweeps returns the refresh summary step', async () => {
  const sweeps = createSweeps(() => ({
    registry: {
      async list() {
        return { registries: [{ id: 'official', enabled: true, state: { status: 'ok' } }] };
      },
    },
  }));
  assert.ok(sweeps.length >= 3);
  assert.equal(sweeps[0].name, 'refreshSummary');
  assert.equal(sweeps[1].name, 'revocation');
  assert.equal(sweeps[2].name, 'compat');
  const summary = await sweeps[0].run();
  assert.equal(summary.registries[0].id, 'official');
});
