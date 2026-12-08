import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_REGISTRY_URL } from '#contracts/src/brand/registry.mjs';
import { fingerprint } from '#contracts/src/registry/keys.mjs';
import { createRoutes, routes } from '../../src/admin-api/registry.routes.mjs';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLogger } from '../../src/obs/log.mjs';
import { RegistryFetchError } from '../../src/registry/guarded-fetch.mjs';
import { as, call } from '../http/helpers.mjs';
import { adminSession, boot } from '../kernel/helpers.mjs';
import { makeRegistryFixture } from '../registry/fixtures.mjs';

test('registry routes declare deny-by-default policies', () => {
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies['GET /api/registries'], { permission: 'system:read' });
  assert.deepEqual(policies['GET /api/registry/directory'], { permission: 'system:read' });
  assert.deepEqual(policies['POST /api/registries'], { permission: 'plugin:install' });
  assert.deepEqual(policies['POST /api/registries/fingerprint'], { permission: 'plugin:install' });
  assert.deepEqual(policies['PATCH /api/registries/:id'], { permission: 'plugin:install' });
  assert.deepEqual(policies['DELETE /api/registries/:id'], { permission: 'plugin:install' });
  assert.deepEqual(policies['POST /api/registries/:id/refresh'], { permission: 'plugin:install' });
  assert.equal(createRoutes(() => ({})).length, 7);
});

test('a signed fixture index reaches the directory through refresh', async (t) => {
  const fixture = makeRegistryFixture({ baseUrl: DEFAULT_REGISTRY_URL });
  const h = await boot(t, {
    registryFetch: fixture.fetchBytes,
    registryRootKeys: fixture.rootKeys,
    clock: () => fixture.now,
  });
  const { token } = await adminSession(h);
  const listed = await h.call('GET', '/api/registries', { token });
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.equal(body.registries.length, 1);
  assert.equal(body.registries[0].id, 'official');
  const refreshed = await h.call('POST', '/api/registries/official/refresh', { token });
  const state = await refreshed.json();
  assert.equal(refreshed.status, 200, JSON.stringify(state));
  assert.equal(state.status, 'ok');
  const directory = await h.call('GET', '/api/registry/directory', { token });
  assert.equal(directory.status, 200);
  const dir = await directory.json();
  assert.equal(dir.entries.length, 2);
  assert.ok(dir.entries.every((entry) => entry.registry_kind === 'official'));
  assert.ok(dir.entries.every((entry) => entry.compat.ok === true));
});

test('empty embedded root keys refuse the official refresh with no_root_key', async (t) => {
  const fixture = makeRegistryFixture({ baseUrl: DEFAULT_REGISTRY_URL });
  const h = await boot(t, {
    registryFetch: fixture.fetchBytes,
    registryRootKeys: [],
    clock: () => fixture.now,
  });
  const { token } = await adminSession(h);
  const refreshed = await h.call('POST', '/api/registries/official/refresh', { token });
  assert.equal(refreshed.status, 200);
  const state = await refreshed.json();
  assert.equal(state.status, 'refused');
  assert.equal(state.reason, 'no_root_key');
});

test('unauthenticated callers get 401 and staff without plugin:install get 403 on mutations', async () => {
  const actors = new Map([
    ['Bearer su', { id: 'su-1', type: 'staff', superuser: true }],
    ['Bearer reader', { id: 'staff-1', type: 'staff', grants: ['system:read'] }],
  ]);
  const calls = [];
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: async ({ headers }) => actors.get(headers.authorization) ?? null,
    logger: createLogger({ write: () => {}, level: 'error' }),
  });
  layer.register(
    ...createRoutes(() => ({
      registry: {
        list: async () => ({ registries: [] }),
        preview: async () => ({ ok: true, fingerprint: 'x' }),
        add: async () => {
          calls.push('add');
          return { id: 'r1' };
        },
        update: async () => {
          calls.push('update');
          return { id: 'r1' };
        },
        remove: async () => {
          calls.push('remove');
          return { ok: true };
        },
        refresh: async () => {
          calls.push('refresh');
          return { status: 'ok' };
        },
        directory: async () => ({ entries: [], registries: [] }),
      },
    })),
  );
  assert.equal((await call(layer, 'POST', '/api/registries/official/refresh')).status, 401);
  assert.equal((await call(layer, 'GET', '/api/registries')).status, 401);
  assert.equal((await call(layer, 'POST', '/api/registries/official/refresh', { headers: as('reader') })).status, 403);
  assert.equal((await call(layer, 'DELETE', '/api/registries/x', { headers: as('reader') })).status, 403);
  assert.equal(
    (
      await call(layer, 'POST', '/api/registries/fingerprint', {
        headers: as('reader'),
        body: { url: 'https://private.example.test/', root_public_key: 'abcd', root_key_id: 'root-a' },
      })
    ).status,
    403,
  );
  assert.equal(calls.length, 0);
  assert.equal((await call(layer, 'GET', '/api/registries', { headers: as('reader') })).status, 200);
  assert.equal((await call(layer, 'GET', '/api/registries', { headers: as('su') })).status, 200);
});

test('fingerprint mismatch and official delete return closed-list codes with details.reason', async (t) => {
  const fixture = makeRegistryFixture({ baseUrl: DEFAULT_REGISTRY_URL });
  const added = makeRegistryFixture({ baseUrl: 'https://private.example.test/reg/' });
  const files = new Map([...fixture.files, ...added.files]);
  const h = await boot(t, {
    registryFetch: async ({ url }) => {
      const bytes = files.get(url);
      if (!bytes) throw new RegistryFetchError('failed', 'missing');
      return { status: 200, bytes, headers: {} };
    },
    registryRootKeys: fixture.rootKeys,
    clock: () => fixture.now,
  });
  const { token } = await adminSession(h);
  const preview = await h.call('POST', '/api/registries/fingerprint', {
    token,
    body: {
      url: added.baseUrl,
      root_public_key: added.rootKeys[0].public_key,
      root_key_id: added.rootKeys[0].id,
    },
  });
  assert.equal(preview.status, 200);
  const print = (await preview.json()).fingerprint;
  assert.equal(print, fingerprint(added.rootKeys[0].public_key));
  const mismatch = await h.call('POST', '/api/registries', {
    token,
    body: {
      name: 'Private',
      url: added.baseUrl,
      root_public_key: added.rootKeys[0].public_key,
      root_key_id: added.rootKeys[0].id,
      confirm_fingerprint: 'not-the-fingerprint',
    },
  });
  assert.equal(mismatch.status, 400);
  const mismatchBody = await mismatch.json();
  assert.equal(mismatchBody.error.code, 'bad_input');
  assert.equal(mismatchBody.error.details.reason, 'fingerprint_mismatch');
  assert.notEqual(mismatchBody.error.code, 'internal_error');
  const removed = await h.call('DELETE', '/api/registries/official', { token });
  assert.equal(removed.status, 409);
  const removedBody = await removed.json();
  assert.equal(removedBody.error.code, 'conflict');
  assert.equal(removedBody.error.details.reason, 'official_registry');
});

test('repeated mutating calls change nothing further', async (t) => {
  const fixture = makeRegistryFixture({ baseUrl: DEFAULT_REGISTRY_URL });
  const h = await boot(t, {
    registryFetch: fixture.fetchBytes,
    registryRootKeys: fixture.rootKeys,
    clock: () => fixture.now,
  });
  const { token } = await adminSession(h);
  const first = await h.call('POST', '/api/registries/official/refresh', { token });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  const second = await h.call('POST', '/api/registries/official/refresh', { token });
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.status, firstBody.status);
  assert.equal(secondBody.index_version, firstBody.index_version);
  const patch1 = await h.call('PATCH', '/api/registries/official', { token, body: { enabled: false } });
  assert.equal(patch1.status, 200);
  const patch2 = await h.call('PATCH', '/api/registries/official', { token, body: { enabled: false } });
  assert.equal(patch2.status, 200);
  assert.equal((await patch2.json()).enabled, false);
});
