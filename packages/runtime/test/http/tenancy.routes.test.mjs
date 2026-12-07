import assert from 'node:assert/strict';
import test from 'node:test';
import { createAudit } from '../../src/audit/audit.mjs';
import { createTenancyRoutes } from '../../src/http/tenancy.routes.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { createSettings } from '../../src/settings/settings.mjs';
import { createTenancy } from '../../src/tenancy/mode.mjs';
import { addSuperuser, makeRbac, SYSTEM, seedRows } from '../rbac/helpers.mjs';
import { call, makeLayer } from './helpers.mjs';

async function seedDefault(store) {
  await store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES ('t1', 'Default', 'active', 'default', ?)`,
    ['2030-01-01T00:00:00.000Z'],
  );
  await store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES ('s1', 't1', 'Default store', 'active', 'default', ?)`,
    ['2030-01-01T00:00:00.000Z'],
  );
}

async function openTenancy(t, { unlock = false } = {}) {
  const harness = await makeRbac();
  t.after(() => harness.close());
  await seedDefault(harness.store);
  const audit = createAudit({ store: harness.store });
  const settings = createSettings({ audit });
  const locked = createTenancy({ store: harness.store, settings, audit, env: {} });
  const unlocked = createTenancy({
    store: harness.store,
    settings,
    audit,
    env: { NODE_ENV: 'test' },
    unlockForTests: true,
  });
  const tenancy = unlock ? unlocked : locked;
  const root = await addSuperuser(harness, 'Owner');
  const staff = new Map([['root', { id: root.id, type: 'staff', superuser: true }]]);
  const seeded = { ...harness, resolver: harness.rbac.resolver };
  const reader = await seedRows(seeded, { policies: ['tenant:read'] });
  staff.set('reader', { id: reader.actorId, type: 'staff' });

  const role = await harness.tx((tx) =>
    harness.rbac.roles.create(tx, { name: 'provisioner', policies: ['tenant:write'], actor: SYSTEM }),
  );
  const key = await harness.tx((tx) => harness.rbac.apiKeys.create(tx, { name: 'signup', actor: SYSTEM }));
  await harness.tx((tx) => harness.rbac.actors.assign(tx, { actorId: key.id, roleId: role.id, actor: SYSTEM }));

  const authenticate = harness.rbac.withPermissions(async (input) => {
    const fromHeader = staff.get(input.headers['x-actor']);
    if (fromHeader) return fromHeader;
    return harness.rbac.authenticateApiKey(input);
  });
  const routes = createTenancyRoutes(() => ({ store: harness.store, settings, tenancy }));
  const idempotency = createIdempotency({
    store: harness.store,
    scope: () => ({ tenant: 'platform', store: 'platform' }),
  });
  const { layer } = makeLayer(routes, { authorize: harness.rbac.authorize, authenticate, idempotency });
  const asRoot = (suffix = '') => ({
    'x-actor': 'root',
    'idempotency-key': `ik-tenancy-${suffix || Math.random().toString(36).slice(2)}`,
  });
  return { harness, layer, asRoot, settings, locked, unlocked, keyToken: key.token, store: harness.store };
}

test('mode 1 refuses tenant create with precondition_failed and writes no row', async (t) => {
  const { layer, asRoot, store } = await openTenancy(t, { unlock: false });
  const before = await store.get(`SELECT COUNT(*) AS n FROM tenants`);
  const res = await call(layer, 'POST', '/api/tenants', {
    headers: asRoot('mode1'),
    body: { name: 'Acme', store_name: 'Main', time_zone: 'UTC' },
  });
  assert.equal(res.status, 412);
  assert.equal(res.json.error.code, 'precondition_failed');
  const after = await store.get(`SELECT COUNT(*) AS n FROM tenants`);
  assert.equal(Number(after.n), Number(before.n));

  const listed = await call(layer, 'GET', '/api/tenants', { headers: { 'x-actor': 'root' } });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.mode, 1);
  assert.equal(listed.json.tenants.length, 1);
  assert.equal(listed.json.tenants[0].is_default, true);
  assert.equal(listed.json.tenants[0].stores.length, 1);
});

test('unlocked mode creates a tenant and store, and replays the idempotency key', async (t) => {
  const { layer, asRoot, store, settings } = await openTenancy(t, { unlock: true });
  const headers = asRoot('create');
  const created = await call(layer, 'POST', '/api/tenants', {
    headers,
    body: { name: 'Acme', store_name: 'Main', time_zone: 'Asia/Kolkata' },
  });
  assert.equal(created.status, 201);
  assert.ok(created.json.tenant_id);
  assert.ok(created.json.store_id);

  const zone = await settings.get(store, {
    owner: 'core',
    key: 'store.time_zone',
    scope: { tenantId: created.json.tenant_id, storeId: created.json.store_id },
  });
  assert.equal(zone, 'Asia/Kolkata');

  const replay = await call(layer, 'POST', '/api/tenants', {
    headers,
    body: { name: 'Acme', store_name: 'Main', time_zone: 'Asia/Kolkata' },
  });
  assert.equal(replay.status, 201);
  assert.deepEqual(replay.json, created.json);
  const tenants = await store.all(`SELECT id FROM tenants`);
  assert.equal(tenants.length, 2);
});

test('store create checks the tenant and missing keys or rights are refused', async (t) => {
  const { layer, asRoot, keyToken } = await openTenancy(t, { unlock: true });
  const tenant = await call(layer, 'POST', '/api/tenants', {
    headers: asRoot('parent'),
    body: { name: 'Parent' },
  });
  assert.equal(tenant.status, 201);

  const store = await call(layer, 'POST', `/api/tenants/${tenant.json.tenant_id}/stores`, {
    headers: asRoot('store'),
    body: { name: 'Shop', time_zone: 'UTC' },
  });
  assert.equal(store.status, 201);
  assert.equal(store.json.tenant_id, tenant.json.tenant_id);

  assert.equal(
    (
      await call(layer, 'POST', '/api/tenants/missing/stores', {
        headers: asRoot('missing'),
        body: { name: 'X' },
      })
    ).status,
    404,
  );

  assert.equal(
    (await call(layer, 'POST', '/api/tenants', { headers: { 'x-actor': 'root' }, body: { name: 'No key' } })).json.error
      .code,
    'idempotency_key_missing',
  );

  assert.equal(
    (
      await call(layer, 'POST', '/api/tenants', {
        headers: { 'x-actor': 'reader', 'idempotency-key': 'ik-forbidden' },
        body: { name: 'No' },
      })
    ).status,
    403,
  );

  const viaKey = await call(layer, 'POST', '/api/tenants', {
    headers: { authorization: `Bearer ${keyToken}`, 'idempotency-key': 'ik-api-key' },
    body: { name: 'From key', store_name: 'Key store' },
  });
  assert.equal(viaKey.status, 201);
});
