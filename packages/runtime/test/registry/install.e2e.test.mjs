import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { pluginSource, writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function buildInstallable(t, { name = 'widget-x', version = '1.0.0', reviewed = true, manifest = {} } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'install-plugin-'));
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

async function bootWithRegistry(t, { entry, blobs, extraPlugins = [] } = {}) {
  // Index windows must cover wall-clock now so the kernel can keep its real clock (a frozen
  // clock stalls application swaps that wait on the gate drain).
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

test('one confirmed install goes from the signed index to an active plugin', async (t) => {
  const { entry, blobs } = buildInstallable(t);
  const { h, admin } = await bootWithRegistry(t, { entry, blobs });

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
  assert.equal(body.plugin, entry.name);
  assert.equal(body.version, entry.version);
  assert.equal(body.state, 'active');
  assert.equal(body.configure.plugin, entry.name);
  assert.deepEqual(body.installed, [{ name: entry.name, version: entry.version }]);

  const folder = path.join(h.dir, 'plugins', `${entry.name}-${entry.version}`);
  assert.ok(fs.existsSync(path.join(folder, 'plugin.json')));
  assert.ok(fs.existsSync(path.join(folder, 'registry-entry.json')));

  const list = JSON.parse(fs.readFileSync(path.join(h.dir, 'plugins.json'), 'utf8'));
  const listEntry = list.find((item) => item.name === entry.name);
  assert.ok(listEntry);
  assert.equal(listEntry.trust, 'reviewed');
  assert.equal(listEntry.enabled, true);

  const row = await h.kernel.store.get(`SELECT * FROM plugin_installs WHERE plugin = ? AND version = ?`, [
    entry.name,
    entry.version,
  ]);
  assert.ok(row);
  assert.equal(row.bundle_sha256, entry.bundle.sha256);
  assert.equal(row.reviewed, 1);

  const audit = await h.kernel.store.get(
    `SELECT outcome, details_json FROM audit_log WHERE action = 'plugin.install' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  assert.ok(audit);
  assert.equal(audit.outcome, 'success');
  assert.equal(JSON.parse(audit.details_json).result, 'ok');

  const probe = await h.call('GET', `/plugins/${entry.name}/greet/world`, { token: admin.token });
  const probeBody = await probe.json();
  assert.equal(probe.status, 200, JSON.stringify(probeBody));
  assert.equal(probeBody.hello, 'world');

  const again = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name: entry.name,
      version: entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  assert.equal(again.status, 409);
  const denied = await again.json();
  assert.equal(denied.error?.details?.reason, 'already_installed');
});

test('install refuses without a session and without plugin:install', async (t) => {
  const { entry, blobs } = buildInstallable(t);
  const { h } = await bootWithRegistry(t, { entry, blobs });
  const anon = await h.call('POST', '/api/registry/install', {
    body: {
      registry_id: 'official',
      name: entry.name,
      version: entry.version,
      confirm: { capabilities: [], network_domains: [], dependencies: [] },
    },
  });
  assert.equal(anon.status, 401);
});
