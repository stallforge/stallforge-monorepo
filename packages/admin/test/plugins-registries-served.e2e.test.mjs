import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '../../contracts/src/brand/registry.mjs';
import { fingerprint } from '../../contracts/src/registry/keys.mjs';
import { RegistryFetchError } from '../../runtime/src/registry/guarded-fetch.mjs';
import { adminSession, variable } from '../../runtime/test/kernel/helpers.mjs';
import { writePlugin } from '../../runtime/test/loader/helpers.mjs';
import { bootMixed } from '../../runtime/test/plugins/world.mjs';
import { entryFromPluginDir, makeRegistryFixture, pluginEntry } from '../../runtime/test/registry/fixtures.mjs';
import { createApi } from '../src/lib/api.ts';
import { reviewPath } from '../src/pages/plugins/model.ts';
import { loadDirectory, refreshRegistry } from '../src/pages/plugins-directory/api.ts';
import { noticeOf, rowsFrom } from '../src/pages/plugins-directory/model.ts';
import {
  addRegistry,
  listRegistries,
  previewRegistry,
  refreshRegistry as refreshListed,
  removeRegistry,
  updateRegistry,
} from '../src/pages/plugins-registries/api.ts';
import { fingerprintMatches, isRegistryAddress } from '../src/pages/plugins-registries/model.ts';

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
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-directory-'));
  t.after(() => fs.rmSync(staging, { recursive: true, force: true }));
  const written = writePlugin(staging, name, {
    manifest: { type: 'example', version, capabilities: [], ...routed(name), ...manifest },
    source: greetSource(),
  });
  const { entry, blobs } = entryFromPluginDir(written.dir, { reviewed, summary: `${name} summary` });
  return { entry, blobs };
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

function fixtureDates(now = new Date()) {
  const issued = new Date(now.getTime() - 2 * 86400_000).toISOString();
  return {
    now,
    issued_at: issued,
    expires_at: new Date(now.getTime() + 14 * 86400_000).toISOString(),
    not_before: issued,
    cert_expires_at: new Date(now.getTime() + 90 * 86400_000).toISOString(),
  };
}

function makeTimedFixture(options = {}) {
  const dates = fixtureDates(options.now ?? new Date());
  return makeRegistryFixture({ ...dates, ...options, now: dates.now });
}

async function bootWithRegistry(t, { plugins, extraFetch, extraRootKeys = [] } = {}) {
  const blobs = new Map();
  const entries = [];
  for (const plugin of plugins) {
    for (const [hash, bytes] of plugin.blobs) blobs.set(hash, bytes);
    entries.push(plugin.entry);
  }
  const fx = makeTimedFixture({
    baseUrl: DEFAULT_REGISTRY_URL,
    plugins: entries,
    blobs,
  });
  const fetchBytes = async (args) => {
    if (extraFetch) {
      try {
        return await extraFetch(args);
      } catch (error) {
        if (String(args.url).startsWith(fx.baseUrl)) return fx.fetchBytes(args);
        throw error;
      }
    }
    return fx.fetchBytes(args);
  };
  const h = await bootMixed(t, {
    data: [],
    env: { ...variable('GATE_DRAIN_MS', '500') },
    registryFetch: fetchBytes,
    registryRootKeys: [...fx.rootKeys, ...extraRootKeys],
  });
  const admin = await adminSession(h);
  await h.kernel.store.run(`UPDATE registries SET url = ? WHERE id = 'official'`, [fx.baseUrl]);
  assert.equal((await h.call('POST', '/api/registries/official/refresh', { token: admin.token })).status, 200);
  return { h, admin, fx };
}

async function readJson(res) {
  const text = await res.text();
  let body = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  return { status: res.status, body, text };
}

async function installPlugin(h, admin, entry, registryId = 'official') {
  const res = await h.call('POST', '/api/registry/install', {
    token: admin.token,
    body: {
      registry_id: registryId,
      name: entry.name,
      version: entry.version,
      confirm: {
        capabilities: entry.capabilities ?? [],
        network_domains: entry.network_domains ?? [],
        dependencies: [],
        unreviewed: entry.reviewed !== true,
      },
    },
  });
  assert.equal(res.status, 200, await res.text());
}

test('directory lists fixture plugins with trust compat and Install paths', async (t) => {
  const reviewed = buildInstallable(t, { name: 'dir-reviewed', reviewed: true });
  const unreviewed = buildInstallable(t, { name: 'dir-unreviewed', reviewed: false });
  const { h, admin } = await bootWithRegistry(t, { plugins: [reviewed, unreviewed] });
  const api = apiClient(h, admin.token);
  const answer = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.equal(answer.entries.length, 2);
  const rows = rowsFrom(answer.entries, { registryCount: answer.registries.length });
  const byName = Object.fromEntries(rows.map((row) => [row.name, row]));
  assert.equal(byName['dir-reviewed'].trust, 'reviewed');
  assert.equal(byName['dir-unreviewed'].trust, 'unreviewed');
  assert.equal(byName['dir-reviewed'].compat.kind, 'compatible');
  assert.equal(
    byName['dir-reviewed'].installPath,
    reviewPath({
      name: 'dir-reviewed',
      version: '1.0.0',
      registryId: 'official',
      mode: 'install',
    }),
  );

  await installPlugin(h, admin, reviewed.entry);
  const after = await loadDirectory(api, AbortSignal.timeout(30_000));
  const installed = after.entries.find((item) => item.name === 'dir-reviewed');
  assert.deepEqual(installed.installed, { version: '1.0.0' });
});

test('unreachable registry leaves the other list intact and retry refreshes that registry only', async (t) => {
  const reviewed = buildInstallable(t, { name: 'keep-ok', reviewed: true });
  const second = makeTimedFixture({
    baseUrl: 'https://private.example.test/reg/',
    plugins: [pluginEntry({ name: 'second-plugin', version: '1.0.0', type: 'example', summary: 'second' })],
  });
  let failSecond = false;
  const { h, admin, fx } = await bootWithRegistry(t, {
    plugins: [reviewed],
    extraRootKeys: second.rootKeys,
    extraFetch: async ({ url }) => {
      if (String(url).startsWith(second.baseUrl)) {
        if (failSecond) throw new RegistryFetchError('failed', 'unreachable fixture');
        return second.fetchBytes({ url });
      }
      return fx.fetchBytes({ url });
    },
  });

  const print = fingerprint(second.rootKeys[0].public_key);
  const added = await h.call('POST', '/api/registries', {
    token: admin.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: {
      name: 'Private',
      url: second.baseUrl,
      root_public_key: second.rootKeys[0].public_key,
      root_key_id: second.rootKeys[0].id,
      confirm_fingerprint: print,
    },
  });
  const addedRead = await readJson(added);
  assert.equal(addedRead.status, 201, addedRead.text);
  const addedBody = addedRead.body;
  // Force a refresh failure after the registry is stored.
  failSecond = true;
  await h.call('POST', `/api/registries/${addedBody.id}/refresh`, {
    token: admin.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });

  const api = apiClient(h, admin.token);
  const answer = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.ok(answer.entries.some((item) => item.name === 'keep-ok'));
  assert.equal(
    answer.entries.some((item) => item.name === 'second-plugin'),
    false,
  );
  const secondState = answer.registries.find((item) => item.id === addedBody.id);
  assert.ok(secondState);
  assert.equal(noticeOf(secondState.state).kind, 'unreachable');

  failSecond = false;
  await refreshRegistry(api, addedBody.id);
  const after = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.ok(after.entries.some((item) => item.name === 'keep-ok'));
  assert.ok(after.entries.some((item) => item.name === 'second-plugin'));
  assert.equal(noticeOf(after.registries.find((item) => item.id === addedBody.id).state).kind, 'ok');
});

test('unverifiable unsigned index shows notice and no rows from that registry', async (t) => {
  const reviewed = buildInstallable(t, { name: 'signed-ok', reviewed: true });
  const second = makeTimedFixture({
    baseUrl: 'https://unsigned.example.test/reg/',
  });
  const { h, admin, fx } = await bootWithRegistry(t, {
    plugins: [reviewed],
    extraRootKeys: second.rootKeys,
    extraFetch: async ({ url }) => {
      if (String(url).startsWith(second.baseUrl)) return second.fetchBytes({ url });
      return fx.fetchBytes({ url });
    },
  });

  const print = fingerprint(second.rootKeys[0].public_key);
  const added = await h.call('POST', '/api/registries', {
    token: admin.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: {
      name: 'Unsigned',
      url: second.baseUrl,
      root_public_key: second.rootKeys[0].public_key,
      root_key_id: second.rootKeys[0].id,
      confirm_fingerprint: print,
    },
  });
  const addedRead = await readJson(added);
  assert.equal(addedRead.status, 201, addedRead.text);
  const addedBody = addedRead.body;
  // Corrupt the signature after add so a later refresh refuses verification.
  second.setFile('index.json.sig', Buffer.from('not-a-signature', 'utf8'));
  await h.call('POST', `/api/registries/${addedBody.id}/refresh`, {
    token: admin.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });

  const api = apiClient(h, admin.token);
  const answer = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.ok(answer.entries.every((item) => item.registry_id !== addedBody.id));
  const notice = noticeOf(answer.registries.find((item) => item.id === addedBody.id).state);
  assert.equal(notice.kind, 'unverifiable');
  assert.ok(notice.reasonKey === 'unsigned' || notice.reasonKey === 'other');
});

test('partial directory keeps ok rows while a second registry fails', async (t) => {
  const reviewed = buildInstallable(t, { name: 'partial-ok', reviewed: true });
  const second = makeTimedFixture({ baseUrl: 'https://partial.example.test/reg/' });
  let failSecond = false;
  const { h, admin, fx } = await bootWithRegistry(t, {
    plugins: [reviewed],
    extraRootKeys: second.rootKeys,
    extraFetch: async ({ url }) => {
      if (String(url).startsWith(second.baseUrl)) {
        if (failSecond) throw new RegistryFetchError('failed', 'partial fixture');
        return second.fetchBytes({ url });
      }
      return fx.fetchBytes({ url });
    },
  });
  const print = fingerprint(second.rootKeys[0].public_key);
  const added = await h.call('POST', '/api/registries', {
    token: admin.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: {
      name: 'Partial',
      url: second.baseUrl,
      root_public_key: second.rootKeys[0].public_key,
      root_key_id: second.rootKeys[0].id,
      confirm_fingerprint: print,
    },
  });
  const addedRead = await readJson(added);
  assert.equal(addedRead.status, 201, addedRead.text);
  const addedBody = addedRead.body;
  failSecond = true;
  await h.call('POST', `/api/registries/${addedBody.id}/refresh`, {
    token: admin.token,
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  const api = apiClient(h, admin.token);
  const answer = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.ok(answer.entries.some((item) => item.name === 'partial-ok'));
  const ok = answer.registries.filter((item) => noticeOf(item.state).kind === 'ok').length;
  const failed = answer.registries.filter((item) => {
    const kind = noticeOf(item.state).kind;
    return kind !== 'ok' && kind !== 'checking';
  }).length;
  assert.ok(ok >= 1 && failed >= 1);
});

test('registries list preview add fingerprint_mismatch disable remove and official_registry', async (t) => {
  const reviewed = buildInstallable(t, { name: 'reg-flow', reviewed: true });
  const second = makeTimedFixture({
    baseUrl: 'https://flow.example.test/reg/',
    plugins: [pluginEntry({ name: 'flow-plugin', version: '1.0.0' })],
  });
  const { h, admin, fx } = await bootWithRegistry(t, {
    plugins: [reviewed],
    extraRootKeys: second.rootKeys,
    extraFetch: async ({ url }) => {
      if (String(url).startsWith(second.baseUrl)) return second.fetchBytes({ url });
      return fx.fetchBytes({ url });
    },
  });
  const api = apiClient(h, admin.token);

  const listed = await listRegistries(api, AbortSignal.timeout(30_000));
  const official = listed.registries.find((item) => item.kind === 'official');
  assert.ok(official);
  assert.equal(official.state.status, 'ok');

  const preview = await previewRegistry(api, {
    url: second.baseUrl,
    root_public_key: second.rootKeys[0].public_key,
    root_key_id: second.rootKeys[0].id,
  });
  assert.equal(preview.ok, true);
  const print = preview.fingerprint;
  assert.equal(print, fingerprint(second.rootKeys[0].public_key));
  assert.equal(fingerprintMatches('deadbeef', print), false);
  assert.equal(isRegistryAddress(second.baseUrl), true);

  await assert.rejects(
    () =>
      addRegistry(api, {
        name: 'Flow',
        url: second.baseUrl,
        root_public_key: second.rootKeys[0].public_key,
        root_key_id: second.rootKeys[0].id,
        confirm_fingerprint: 'not-the-fingerprint',
      }),
    (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.code, 'bad_input');
      assert.equal(error.details?.reason, 'fingerprint_mismatch');
      return true;
    },
  );

  const added = await addRegistry(api, {
    name: 'Flow',
    url: second.baseUrl,
    root_public_key: second.rootKeys[0].public_key,
    root_key_id: second.rootKeys[0].id,
    confirm_fingerprint: print,
  });
  assert.equal(added.kind, 'added');
  await refreshListed(api, added.id);

  const directory = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.ok(directory.entries.some((item) => item.name === 'flow-plugin'));

  const mirrorUrl = 'https://mirror.example.test/registry/';
  for (const [url, bytes] of second.files) {
    if (String(url).startsWith(second.baseUrl)) {
      second.files.set(String(url).replace(second.baseUrl, mirrorUrl), bytes);
    }
  }
  await updateRegistry(api, added.id, { url: mirrorUrl });

  await updateRegistry(api, added.id, { enabled: false });
  const disabledDir = await loadDirectory(api, AbortSignal.timeout(30_000));
  assert.equal(
    disabledDir.entries.some((item) => item.name === 'flow-plugin'),
    false,
  );

  await updateRegistry(api, added.id, { enabled: true });
  await removeRegistry(api, added.id);
  const afterRemove = await listRegistries(api, AbortSignal.timeout(30_000));
  assert.equal(
    afterRemove.registries.some((item) => item.id === added.id),
    false,
  );

  await assert.rejects(
    () => removeRegistry(api, 'official'),
    (error) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, 'conflict');
      assert.equal(error.details?.reason, 'official_registry');
      return true;
    },
  );

  const audits = await (await h.call('GET', '/api/audit?action_prefix=registry.', { token: admin.token })).json();
  const actions = (audits.entries ?? []).map((entry) => entry.action);
  assert.ok(actions.some((action) => String(action).includes('registry')));
});
