import assert from 'node:assert/strict';
import test from 'node:test';
import { createKeyRoutes } from '../../src/http/keys.routes.mjs';
import { resolveStore } from '../../src/tenancy/store-resolve.mjs';
import { addSuperuser, makeRbac, SYSTEM } from '../rbac/helpers.mjs';
import { call, makeLayer } from './helpers.mjs';

const ORIGIN = 'https://shop.example';

async function seedStores(t) {
  await t.store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
    't1',
    'One',
    'active',
    '2030-01-01T00:00:00.000Z',
  ]);
  for (const id of ['s1', 's2']) {
    await t.store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
      id,
      't1',
      id,
      'active',
      '2030-01-01T00:00:00.000Z',
    ]);
  }
}

async function openKeys(t) {
  const harness = await makeRbac();
  t.after(() => harness.close());
  await seedStores(harness);
  const root = await addSuperuser(harness, 'Owner');
  const staff = new Map([['root', { id: root.id, type: 'staff', superuser: true }]]);
  const authenticate = harness.rbac.withPermissions(async (input) => staff.get(input.headers['x-actor']) ?? null);
  const routes = createKeyRoutes(() => ({
    store: harness.store,
    apiKeys: harness.rbac.apiKeys,
    actors: harness.rbac.actors,
  }));
  const { layer } = makeLayer(routes, {
    authorize: harness.rbac.authorize,
    authenticate,
  });
  const asRoot = {
    'x-actor': 'root',
    'idempotency-key': `ik-${Math.random().toString(36).slice(2)}`,
  };
  return { harness, layer, asRoot };
}

test('staff can create, rotate and revoke a publishable key; the full key is shown only then; a bad origin is refused', async (t) => {
  const { harness, layer, asRoot } = await openKeys(t);
  const created = await call(layer, 'POST', '/api/keys/publishable', {
    headers: asRoot,
    body: {
      tenant_id: 't1',
      store_id: 's1',
      allowed_origins: [ORIGIN],
      allowed_routes: ['catalog:list'],
    },
  });
  assert.equal(created.status, 201);
  assert.match(created.json.key, /^pk_[A-Za-z0-9_-]{43}$/);
  assert.equal(created.json.prefix, created.json.key.slice(0, 8));
  assert.ok(created.json.id);
  const keyValue = created.json.key;
  const keyId = created.json.id;

  const listed = await call(layer, 'GET', '/api/keys/publishable?store_id=s1&tenant_id=t1', {
    headers: { 'x-actor': 'root' },
  });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.keys.length, 1);
  assert.equal(listed.json.keys[0].id, keyId);
  assert.equal(Object.hasOwn(listed.json.keys[0], 'key'), false);
  assert.ok(!JSON.stringify(listed.json).includes(keyValue));

  assert.deepEqual(await resolveStore(harness.store, { key: keyValue }), {
    via: 'key',
    tenant: 't1',
    store: 's1',
    keyId,
    allowedOrigins: [ORIGIN],
    allowedRoutes: ['catalog:list'],
  });

  const badOrigin = await call(layer, 'POST', '/api/keys/publishable', {
    headers: { ...asRoot, 'idempotency-key': 'ik-bad-origin' },
    body: {
      tenant_id: 't1',
      store_id: 's1',
      allowed_origins: ['https://shop.example/path'],
      allowed_routes: [],
    },
  });
  assert.equal(badOrigin.status, 400);
  assert.equal(badOrigin.json.error.code, 'bad_input');

  const patched = await call(layer, 'PATCH', `/api/keys/publishable/${keyId}`, {
    headers: { ...asRoot, 'idempotency-key': 'ik-patch' },
    body: { allowed_origins: ['https://other.example'], allowed_routes: [] },
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(patched.json.allowed_origins, ['https://other.example']);
  assert.equal(Object.hasOwn(patched.json, 'key'), false);

  const rotated = await call(layer, 'POST', `/api/keys/publishable/${keyId}/rotate`, {
    headers: { ...asRoot, 'idempotency-key': 'ik-rotate-pk' },
    body: {},
  });
  assert.equal(rotated.status, 200);
  assert.match(rotated.json.key, /^pk_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(rotated.json.key, keyValue);
  assert.equal(await resolveStore(harness.store, { key: keyValue }), null, 'old publishable value refused at once');
  assert.equal((await resolveStore(harness.store, { key: rotated.json.key }))?.store, 's1');

  const revoked = await call(layer, 'POST', `/api/keys/publishable/${keyId}/revoke`, {
    headers: { ...asRoot, 'idempotency-key': 'ik-revoke-pk' },
    body: {},
  });
  assert.equal(revoked.status, 204);
  assert.equal(await resolveStore(harness.store, { key: rotated.json.key }), null);
});

test('staff can create, rotate and revoke a secret key scoped to one store with roles', async (t) => {
  const { harness, layer, asRoot } = await openKeys(t);
  const role = await harness.tx((tx) =>
    harness.rbac.roles.create(tx, { name: 'reader', policies: ['product:read'], actor: SYSTEM }),
  );

  const created = await call(layer, 'POST', '/api/keys/secret', {
    headers: asRoot,
    body: {
      name: 'integration',
      tenant_id: 't1',
      store_id: 's1',
      role_ids: [role.id],
    },
  });
  assert.equal(created.status, 201);
  assert.match(created.json.token, /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/);
  const token = created.json.token;
  const keyId = created.json.id;

  const listed = await call(layer, 'GET', '/api/keys/secret', { headers: { 'x-actor': 'root' } });
  assert.equal(listed.status, 200);
  assert.ok(listed.json.keys.some((row) => row.id === keyId));
  assert.ok(!JSON.stringify(listed.json).includes(token.split('.')[1]));

  const actor = await harness.rbac.authenticateApiKey({ headers: { authorization: `Bearer ${token}` } });
  assert.equal(actor.id, keyId);
  assert.equal(
    await harness.rbac.authorize(actor, 'product:read', { scope: { tenant_id: 't1', store_id: 's1' } }),
    true,
  );

  const rotated = await call(layer, 'POST', `/api/keys/secret/${keyId}/rotate`, {
    headers: { ...asRoot, 'idempotency-key': 'ik-rotate-sk' },
    body: {},
  });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.json.token, token);
  assert.equal(
    await harness.rbac.authenticateApiKey({ headers: { authorization: `Bearer ${token}` } }),
    null,
    'old secret value refused at once',
  );
  assert.ok(await harness.rbac.authenticateApiKey({ headers: { authorization: `Bearer ${rotated.json.token}` } }));

  const revoked = await call(layer, 'POST', `/api/keys/secret/${keyId}/revoke`, {
    headers: { ...asRoot, 'idempotency-key': 'ik-revoke-sk' },
    body: {},
  });
  assert.equal(revoked.status, 204);
  assert.equal(
    await harness.rbac.authenticateApiKey({ headers: { authorization: `Bearer ${rotated.json.token}` } }),
    null,
  );
});

test('a secret key from store A cannot read store B data', async (t) => {
  const { harness, layer, asRoot } = await openKeys(t);
  const role = await harness.tx((tx) =>
    harness.rbac.roles.create(tx, { name: 'reader-a', policies: ['product:read'], actor: SYSTEM }),
  );
  const created = await call(layer, 'POST', '/api/keys/secret', {
    headers: asRoot,
    body: { name: 'store-a', tenant_id: 't1', store_id: 's1', role_ids: [role.id] },
  });
  assert.equal(created.status, 201);
  const actor = await harness.rbac.authenticateApiKey({
    headers: { authorization: `Bearer ${created.json.token}` },
  });
  assert.ok(actor, 'the new secret key authenticates');
  assert.deepEqual(
    [
      await harness.rbac.authorize(actor, 'product:read', { scope: { tenant_id: 't1', store_id: 's1' } }),
      await harness.rbac.authorize(actor, 'product:read', { scope: { tenant_id: 't1', store_id: 's2' } }),
      await harness.rbac.authorize(actor, 'product:read', {}),
    ],
    [true, false, false],
  );
});

test('key routes declare keys:read and keys:write policies', () => {
  const routes = createKeyRoutes(() => {
    throw new Error('unbound');
  });
  const byId = new Map(routes.map((route) => [route.id, route]));
  assert.equal(byId.get('GET /api/keys/publishable').policy.permission, 'keys:read');
  assert.equal(byId.get('POST /api/keys/publishable').policy.permission, 'keys:write');
  assert.equal(byId.get('POST /api/keys/publishable/:id/rotate').idempotency, 'required');
  assert.equal(byId.get('POST /api/keys/secret').idempotency, 'required');
  assert.equal(byId.get('POST /api/keys/secret/:id/rotate').policy.permission, 'keys:write');
});
