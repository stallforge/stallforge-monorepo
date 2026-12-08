import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { RESTART_NOTICE_AFTER } from '../../src/loader/lifecycle.mjs';
import { childAvailable } from '../child/helpers.mjs';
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
    'export default { async activate() {}, async dispose() {} };',
    '',
  ].join('\n');
}

function buildVersion(t, { name, version, reviewed = true } = {}) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'installed-plugin-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...ROUTED },
    source: versionSource(version),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} ${version}` });
  return { entry, blobs };
}

async function bootWithVersions(t, { name, versions, reviewed = true, env = {} } = {}) {
  const built = versions.map((version) => buildVersion(t, { name, version, reviewed }));
  const blobs = new Map();
  for (const item of built) for (const [hash, bytes] of item.blobs) blobs.set(hash, bytes);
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
    env: { ...variable('GATE_DRAIN_MS', '500'), ...env },
    registryFetch: fx.fetchBytes,
    registryRootKeys: fx.rootKeys,
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  assert.equal((await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).status, 200);
  return { h, admin, built, fx };
}

test('installed list reports reviewed, detached and revoked plugins', async (t) => {
  const { h, admin, built } = await bootWithVersions(t, {
    name: 'listed-one',
    versions: ['1.0.0', '1.1.0'],
  });
  const name = built[0].entry.name;
  assert.equal(
    (
      await h.call('POST', '/api/registry/install', {
        token: admin.token,
        body: {
          registry_id: 'official',
          name,
          version: '1.0.0',
          confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
        },
      })
    ).status,
    200,
  );

  const listed = await h.call('GET', '/api/registry/installed', { token: admin.token });
  const body = await listed.json();
  assert.equal(listed.status, 200, JSON.stringify(body));
  const row = body.plugins.find((item) => item.name === name);
  assert.ok(row);
  assert.equal(row.version, '1.0.0');
  assert.equal(row.reviewed, true);
  assert.equal(row.runs_as, 'process');
  assert.equal(row.detached, false);
  assert.equal(row.upgrade?.version, '1.1.0');
  assert.equal(body.restart.recommended, false);

  // Mark revoked directly on the install row.
  await h.kernel.store.run(
    `UPDATE plugin_installs SET revoked_at = ?, revoke_critical = 1, revoke_reason = ? WHERE plugin = ? AND version = ?`,
    ['2027-01-01T00:00:00.000Z', 'test revoke', name, '1.0.0'],
  );
  const revokedList = await (await h.call('GET', '/api/registry/installed', { token: admin.token })).json();
  const revoked = revokedList.plugins.find((item) => item.name === name);
  assert.equal(revoked.revoked?.critical, true);
  assert.equal(revoked.revoked?.reason, 'test revoke');

  assert.equal((await h.call('POST', '/api/registry/detach', { token: admin.token, body: { name } })).status, 200);
  const detachedList = await (await h.call('GET', '/api/registry/installed', { token: admin.token })).json();
  const detached = detachedList.plugins.find((item) => item.name === name);
  assert.equal(detached.detached, true);
  assert.equal(detached.upgrade, null);
});

test('installed list needs system:read and refuses anonymous', async (t) => {
  const { h } = await bootWithVersions(t, { name: 'listed-auth', versions: ['1.0.0'] });
  assert.equal((await h.call('GET', '/api/registry/installed')).status, 401);
});

test('restart recommended after many in-process upgrades', async (t) => {
  const versions = [];
  for (let i = 0; i <= RESTART_NOTICE_AFTER + 1; i += 1) {
    versions.push(`1.0.${i}`);
  }
  const { h, admin, built } = await bootWithVersions(t, { name: 'hot-loads', versions });
  const name = built[0].entry.name;
  assert.equal(
    (
      await h.call('POST', '/api/registry/install', {
        token: admin.token,
        body: {
          registry_id: 'official',
          name,
          version: '1.0.0',
          confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
        },
      })
    ).status,
    200,
  );

  for (let i = 1; i <= RESTART_NOTICE_AFTER + 1; i += 1) {
    const res = await h.call('POST', '/api/registry/upgrade', {
      token: admin.token,
      body: {
        name,
        version: `1.0.${i}`,
        registry_id: 'official',
        confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: false },
      },
    });
    assert.equal(res.status, 200, await res.text());
  }

  const listed = await (await h.call('GET', '/api/registry/installed', { token: admin.token })).json();
  assert.equal(listed.restart.recommended, true);
  assert.ok(listed.restart.reasons.length > 0);
  assert.equal(typeof listed.restart.old_versions, 'number');
  assert.ok(listed.restart.old_versions >= RESTART_NOTICE_AFTER);
});

test('child upgrades do not raise restart recommended', {
  skip: childAvailable ? false : 'Node is below the child-process minimum',
}, async (t) => {
  const versions = [];
  for (let i = 0; i <= RESTART_NOTICE_AFTER + 1; i += 1) versions.push(`1.0.${i}`);
  const { h, admin, built } = await bootWithVersions(t, {
    name: 'child-hot',
    versions,
    reviewed: false,
  });
  const name = built[0].entry.name;
  assert.equal(
    (
      await h.call('PUT', '/api/plugins/unreviewed-setting', {
        token: admin.token,
        body: { enabled: true, confirm: true },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await h.call('POST', '/api/registry/install', {
        token: admin.token,
        body: {
          registry_id: 'official',
          name,
          version: '1.0.0',
          confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: true },
        },
      })
    ).status,
    200,
  );

  for (let i = 1; i <= RESTART_NOTICE_AFTER + 1; i += 1) {
    const res = await h.call('POST', '/api/registry/upgrade', {
      token: admin.token,
      body: {
        name,
        version: `1.0.${i}`,
        registry_id: 'official',
        confirm: { capabilities: [], network_domains: [], dependencies: [], unreviewed: true },
      },
    });
    assert.equal(res.status, 200, await res.text());
  }
  const listed = await (await h.call('GET', '/api/registry/installed', { token: admin.token })).json();
  assert.equal(listed.restart.recommended, false);
  const row = listed.plugins.find((item) => item.name === name);
  assert.equal(row.runs_as, 'child');
});
