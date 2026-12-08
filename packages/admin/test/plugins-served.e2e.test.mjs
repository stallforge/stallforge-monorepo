import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '../../contracts/src/brand/registry.mjs';
import { adminSession, variable } from '../../runtime/test/kernel/helpers.mjs';
import { writePlugin } from '../../runtime/test/loader/helpers.mjs';
import { bootMixed } from '../../runtime/test/plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture } from '../../runtime/test/registry/fixtures.mjs';
import { createApi } from '../src/lib/api.ts';
import { attach, detach, loadInstalled, removeData, setActive } from '../src/pages/plugins/api.ts';
import { actionsFor, rowsFrom, statusOf } from '../src/pages/plugins/model.ts';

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
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-plugins-'));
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

test('installed list loads a fixture plugin and disable stops its route', async (t) => {
  const built = buildInstallable(t, { name: 'admin-listed' });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);

  const api = apiClient(h, admin.token);
  const loaded = await loadInstalled(api, AbortSignal.timeout(30_000));
  const rows = rowsFrom(loaded.plugins, loaded.installs, loaded.notices);
  const row = rows.find((item) => item.name === 'admin-listed');
  assert.ok(row, 'fixture plugin missing from joined rows');
  assert.equal(row.trust === 'reviewed' || row.reviewed, true);
  assert.equal(statusOf(row), 'enabled');
  assert.ok(actionsFor(row, ['plugin:install']).includes('disable'));

  await setActive(api, 'admin-listed', false);
  const after = await loadInstalled(api, AbortSignal.timeout(30_000));
  const disabled = rowsFrom(after.plugins, after.installs, after.notices).find((item) => item.name === 'admin-listed');
  assert.equal(statusOf(disabled), 'disabled');
  assert.equal((await h.call('GET', '/plugins/admin-listed/greet/world', { token: admin.token })).status, 404);
});

test('detach attach and remove-data sequence with dependents and audit', async (t) => {
  const base = buildInstallable(t, { name: 'base-dep', version: '1.0.0' });
  const child = buildInstallable(t, {
    name: 'needs-base',
    version: '1.0.0',
    manifest: { dependencies: [{ plugin: 'base-dep', range: '^1.0.0' }] },
  });
  const { h, admin } = await bootWithPlugins(t, [base, child]);
  await installPlugin(h, admin, base.entry);
  await installPlugin(h, admin, child.entry);
  const api = apiClient(h, admin.token);

  await assert.rejects(
    () => detach(api, 'base-dep'),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.details?.reason, 'has_dependents');
      return true;
    },
  );

  await detach(api, 'needs-base');
  await detach(api, 'base-dep');

  const loaded = await loadInstalled(api, AbortSignal.timeout(30_000));
  assert.ok(loaded.installs.some((item) => item.name === 'base-dep' && item.detached));

  await attach(api, 'base-dep');
  const reattached = await loadInstalled(api, AbortSignal.timeout(30_000));
  assert.ok(reattached.installs.some((item) => item.name === 'base-dep' && !item.detached));

  await detach(api, 'base-dep');
  await assert.rejects(
    () => removeData(api, 'base-dep', 'wrong-name'),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.details?.reason, 'confirm_name_mismatch');
      return true;
    },
  );
  await removeData(api, 'base-dep', 'base-dep');

  const detachAudits = await (
    await h.call('GET', '/api/audit?action_prefix=plugin.detach', { token: admin.token })
  ).json();
  assert.ok((detachAudits.entries ?? []).some((entry) => entry.action === 'plugin.detach'));

  const attachAudits = await (
    await h.call('GET', '/api/audit?action_prefix=plugin.attach', { token: admin.token })
  ).json();
  assert.ok((attachAudits.entries ?? []).some((entry) => entry.action === 'plugin.attach'));

  const removeAudits = await (
    await h.call('GET', '/api/audit?action_prefix=plugin.remove_data', { token: admin.token })
  ).json();
  assert.ok((removeAudits.entries ?? []).some((entry) => entry.action === 'plugin.remove_data'));
});

test('revoked critical status surfaces through the installed join', async (t) => {
  const built = buildInstallable(t, { name: 'to-revoke' });
  const { h, admin } = await bootWithPlugins(t, [built]);
  await installPlugin(h, admin, built.entry);

  await h.kernel.store.run(
    `UPDATE plugin_installs SET revoked_at = ?, revoke_critical = 1, revoke_reason = ? WHERE plugin = ? AND version = ?`,
    ['2027-01-01T00:00:00.000Z', 'fixture revoke', 'to-revoke', '1.0.0'],
  );

  const api = apiClient(h, admin.token);
  const loaded = await loadInstalled(api, AbortSignal.timeout(30_000));
  const row = rowsFrom(loaded.plugins, loaded.installs, loaded.notices).find((item) => item.name === 'to-revoke');
  assert.equal(statusOf(row), 'revoked_critical');
});
