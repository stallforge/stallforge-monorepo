import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { adminSession, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from './fixtures.mjs';

const ROUTED = {
  policies: [{ resource: 'greeting', operations: ['read'] }],
  routes: [{ method: 'GET', path: '/greet/:who', handler: 'greet', policy: 'greeting:read' }],
};

function versionSource(version) {
  return [
    'export const handlers = {',
    `  greet: async (request) => ({ status: 200, body: { hello: request.params.who, version: '${version}' } }),`,
    '};',
    'export default {',
    '  async activate() {},',
    '  async dispose() {},',
    '};',
    '',
  ].join('\n');
}

function buildVersion(t, { name = 'widget-up', version, reviewed = true } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: {
      type: 'example',
      version,
      capabilities: [],
      ...ROUTED,
    },
    source: versionSource(version),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} ${version}` });
  return { written, entry, blobs };
}

async function bootWithVersions(t, versions) {
  const built = versions.map((version) => buildVersion(t, { version }));
  const blobs = new Map();
  for (const item of built) {
    for (const [hash, bytes] of item.blobs) blobs.set(hash, bytes);
  }
  const now = new Date();
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  const expires = new Date(now.getTime() + 14 * 86400_000).toISOString();
  const certExpires = new Date(now.getTime() + 90 * 86400_000).toISOString();
  const fx = makeRegistryFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: built.map((item) => item.entry),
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
  assert.equal(refreshed.status, 200, await refreshed.text());
  return { h, admin, fx, built };
}

test('confirmed upgrade moves an in-process plugin from 1.0.0 to 1.1.0', async (t) => {
  const { h, admin, built } = await bootWithVersions(t, ['1.0.0', '1.1.0']);
  const name = built[0].entry.name;

  const installed = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: 'official',
      name,
      version: '1.0.0',
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  assert.equal(installed.status, 200, await installed.text());

  const review = await h.call('GET', `/api/registry/upgrade/${name}`, { token: admin.token });
  const reviewBody = await review.json();
  assert.equal(review.status, 200, JSON.stringify(reviewBody));
  assert.equal(reviewBody.upgrade?.version, '1.1.0');
  assert.equal(reviewBody.old_code_stays_in_memory, true);

  const upgraded = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  const body = await upgraded.json();
  assert.equal(upgraded.status, 200, JSON.stringify(body));
  assert.equal(body.version, '1.1.0');

  const probe = await h.call('GET', `/plugins/${name}/greet/world`, { token: admin.token });
  assert.equal(probe.status, 200);
  assert.equal((await probe.json()).version, '1.1.0');

  const row = await h.kernel.store.get(`SELECT * FROM plugin_installs WHERE plugin = ? AND version = ?`, [
    name,
    '1.1.0',
  ]);
  assert.ok(row);
  assert.equal(row.previous_version, '1.0.0');
  assert.ok(row.previous_dir);
  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', row.previous_dir)));
  assert.ok(fs.existsSync(path.join(h.dir, 'plugins', `${name}-1.1.0`)));

  const audit = await h.kernel.store.get(
    `SELECT outcome, details_json FROM audit_log WHERE action = 'plugin.upgrade' ORDER BY occurred_at DESC LIMIT 1`,
    [],
  );
  assert.ok(audit);
  assert.equal(audit.outcome, 'success');
  assert.equal(JSON.parse(audit.details_json).result, 'ok');

  // Idempotent replay: same call changes nothing further.
  const again = await h.call('POST', '/api/registry/upgrade', {
    token: admin.token,
    body: {
      name,
      version: '1.1.0',
      registry_id: 'official',
      confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
    },
  });
  assert.equal(again.status, 409);
  const denied = await again.json();
  assert.equal(denied.error?.details?.reason, 'not_an_upgrade');
});
