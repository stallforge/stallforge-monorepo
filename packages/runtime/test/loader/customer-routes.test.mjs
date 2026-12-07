import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCustomerSessionStore } from '../../src/auth/customer-sessions.mjs';
import { createPublishableGate } from '../../src/http/publishable.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { buildRoutes } from '../../src/loader/routes.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { newKey } from '../../src/tenancy/store-resolve.mjs';
import { as, call, makeLayer } from '../http/helpers.mjs';

const ORIGIN = 'https://shop.example';

async function setupEnv(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loader-customer-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const now = '2026-06-01T00:00:00.000Z';
  await store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
    't1',
    'T1',
    'active',
    now,
  ]);
  for (const s of ['s1', 's2']) {
    await store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
      s,
      't1',
      s,
      'active',
      now,
    ]);
  }
  const addKey = async (storeId) => {
    const { key, hash, prefix } = newKey();
    await store.run(
      'INSERT INTO publishable_keys (id, for_tenant, for_store, key_hash, key_prefix, allowed_origins, allowed_routes, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [`k-${prefix}`, 't1', storeId, hash, prefix, JSON.stringify([ORIGIN]), JSON.stringify([]), 'active', now],
    );
    return key;
  };
  const keyS1 = await addKey('s1');
  const keyS2 = await addKey('s2');
  fs.writeFileSync(path.join(dir, 'fields.json'), JSON.stringify({ allow: ['id', 'actor', 'hits'] }));
  return { dir, store, keyS1, keyS2 };
}

test('buildRoutes passes request.actor for customer sessions, omits for staff/anon, handles idempotency none set-cookie and credentialed preflight', async (t) => {
  const { dir, store, keyS1, keyS2 } = await setupEnv(t);
  const customerSessions = createCustomerSessionStore({ store, clock: () => new Date('2026-06-01T00:00:00.000Z') });
  const gate = createPublishableGate({ store });
  const currentScope = { tenant: 't1', store: 's1' };
  const idempotency = createIdempotency({ store, scope: () => currentScope });

  const recorded = [];
  let signInHits = 0;
  const manifest = {
    name: 'accounts',
    type: 'example',
    routes: [
      {
        method: 'GET',
        path: '/me',
        handler: 'me',
        policy: 'customer',
        public_fields: 'fields.json',
      },
      {
        method: 'POST',
        path: '/sessions',
        handler: 'signIn',
        policy: 'publishable',
        credentials: true,
        idempotency: 'none',
        public_fields: 'fields.json',
      },
      {
        method: 'GET',
        path: '/catalog',
        handler: 'catalog',
        policy: 'publishable',
        public_fields: 'fields.json',
      },
      {
        method: 'GET',
        path: '/admin/customers',
        handler: 'adminList',
        policy: 'accounts:read',
      },
    ],
  };

  const routes = buildRoutes(
    manifest,
    async (_plugin, handler, request) => {
      recorded.push({ handler, request });
      if (handler === 'signIn') {
        signInHits += 1;
        const issued = await customerSessions.issue({ tenant: 't1', store: 's1', customerId: 'cust_1' });
        return {
          status: 200,
          headers: { 'set-cookie': issued.setCookie },
          body: { id: issued.id, hits: signInHits },
        };
      }
      if (handler === 'me') {
        return { status: 200, body: { id: request.actor.id, actor: request.actor } };
      }
      return { status: 200, body: { id: 'ok' } };
    },
    ['system'],
    { gate, pluginDir: dir },
  );

  // Preflight routes exist for customer, credentials publishable, and plain publishable.
  const optionsPaths = routes.filter((r) => r.method === 'OPTIONS').map((r) => r.path);
  assert.deepEqual(optionsPaths.sort(), [
    '/plugins/accounts/catalog',
    '/plugins/accounts/me',
    '/plugins/accounts/sessions',
  ]);

  const { layer } = makeLayer(routes, {
    idempotency,
    authenticateCustomer: customerSessions.authenticate,
  });

  // Sign-in with Idempotency-Key ignores idempotency store, returns Set-Cookie, and never replays.
  const signIn1 = await call(layer, 'POST', '/plugins/accounts/sessions', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1, 'idempotency-key': 'same-key' },
    body: { email: 'ada@example.test' },
  });
  assert.equal(signIn1.status, 200);
  const setCookie = signIn1.headers.get('set-cookie');
  assert.ok(setCookie?.startsWith('sf_sid=sfc_'));
  assert.equal(signIn1.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(signIn1.json.hits, 1);

  const signIn2 = await call(layer, 'POST', '/plugins/accounts/sessions', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1, 'idempotency-key': 'same-key' },
    body: { email: 'ada@example.test' },
  });
  assert.equal(signIn2.status, 200);
  assert.equal(signIn2.headers.get('idempotent-replayed'), null);
  assert.equal(signIn2.json.hits, 2);
  assert.equal((await store.get('SELECT COUNT(*) AS n FROM idempotency_keys', [])).n, 0);

  const cookiePair = setCookie.split(';')[0];

  // Customer route gets request.actor and withheld cookie/authorization headers.
  const me = await call(layer, 'GET', '/plugins/accounts/me', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1, cookie: cookiePair, authorization: 'Bearer ignored' },
  });
  assert.equal(me.status, 200);
  assert.deepEqual(me.json.actor, { type: 'customer', id: 'cust_1', session_id: signIn1.json.id });
  assert.equal(me.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(me.headers.get('cache-control'), 'no-store');
  const meReq = recorded.find((r) => r.handler === 'me').request;
  assert.equal(meReq.headers.cookie, undefined);
  assert.equal(meReq.headers.authorization, undefined);

  // Same cookie under store s2 fails with 401.
  const wrongStore = await call(layer, 'GET', '/plugins/accounts/me', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS2, cookie: cookiePair },
  });
  assert.equal(wrongStore.status, 401);

  // Anonymous plain publishable request has no actor key.
  const cat = await call(layer, 'GET', '/plugins/accounts/catalog', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1 },
  });
  assert.equal(cat.status, 200);
  assert.equal(cat.headers.get('access-control-allow-credentials'), null);
  assert.equal(Object.hasOwn(recorded.find((r) => r.handler === 'catalog').request, 'actor'), false);

  // Staff route request has no actor key.
  const adminRes = await call(layer, 'GET', '/plugins/accounts/admin/customers', {
    headers: as('su'),
  });
  assert.equal(adminRes.status, 200);
  assert.equal(Object.hasOwn(recorded.find((r) => r.handler === 'adminList').request, 'actor'), false);

  // Preflight credentials: true on customer and sign-in, omitted on plain publishable.
  const optCustomer = await call(layer, 'OPTIONS', '/plugins/accounts/me', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1 },
  });
  assert.equal(optCustomer.status, 204);
  assert.equal(optCustomer.headers.get('access-control-allow-credentials'), 'true');
  assert.equal(optCustomer.headers.get('vary'), 'Origin');

  const optSession = await call(layer, 'OPTIONS', '/plugins/accounts/sessions', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1 },
  });
  assert.equal(optSession.status, 204);
  assert.equal(optSession.headers.get('access-control-allow-credentials'), 'true');

  const optCatalog = await call(layer, 'OPTIONS', '/plugins/accounts/catalog', {
    headers: { origin: ORIGIN, 'x-publishable-key': keyS1 },
  });
  assert.equal(optCatalog.status, 204);
  assert.equal(optCatalog.headers.get('access-control-allow-credentials'), null);
});
