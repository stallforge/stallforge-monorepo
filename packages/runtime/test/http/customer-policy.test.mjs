import assert from 'node:assert/strict';
import test from 'node:test';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { as, call, makeLayer } from './helpers.mjs';

const ORIGIN = 'https://shop.example';
const keep = (value) => value;

function stubPrepare(tenant = 't1', store = 's1') {
  return async ({ headers }) => {
    const key = headers['x-publishable-key'];
    if (key === 'pk-store-2') {
      return {
        tenant,
        store: 's2',
        headers: { 'access-control-allow-origin': ORIGIN, vary: 'Origin', 'access-control-allow-credentials': 'true' },
      };
    }
    return {
      tenant,
      store,
      headers: { 'access-control-allow-origin': ORIGIN, vary: 'Origin', 'access-control-allow-credentials': 'true' },
    };
  };
}

function stubCustomerAuth() {
  return async ({ headers, tenant, store }) => {
    if (headers.cookie === 'sf_sid=valid-s1' && tenant === 't1' && store === 's1') {
      return { type: 'customer', id: 'cust_1', sessionId: 'sess_1' };
    }
    return null;
  };
}

test('customer route requires customer cookie, attaches actor, forces no-store, and rejects staff or wrong store', async () => {
  const customerRoute = defineRoute({
    method: 'GET',
    path: '/plugins/accounts/me',
    stages: STAGES,
    policy: { customer: true },
    publicFields: keep,
    prepare: stubPrepare(),
    handler: async (ctx) => ({
      headers: { 'cache-control': 'public, max-age=300' },
      body: { actor: ctx.actor, tenant: ctx.tenant, store: ctx.store },
    }),
  });
  const staffRoute = defineRoute({
    method: 'GET',
    path: '/staff/orders',
    stages: STAGES,
    policy: { permission: 'orders:read' },
    handler: async () => ({ body: { ok: true } }),
  });

  const { layer } = makeLayer([customerRoute, staffRoute], { authenticateCustomer: stubCustomerAuth() });

  // No cookie -> 401.
  const noCookie = await call(layer, 'GET', '/plugins/accounts/me');
  assert.equal(noCookie.status, 401);
  assert.equal(noCookie.json.error.code, 'unauthenticated');

  // Staff Bearer token on customer route -> 401.
  const staffOnCustomer = await call(layer, 'GET', '/plugins/accounts/me', { headers: as('su') });
  assert.equal(staffOnCustomer.status, 401);

  // Customer cookie on staff route -> 401.
  const customerOnStaff = await call(layer, 'GET', '/staff/orders', {
    headers: { cookie: 'sf_sid=valid-s1' },
  });
  assert.equal(customerOnStaff.status, 401);

  // Wrong store key -> 401.
  const wrongStore = await call(layer, 'GET', '/plugins/accounts/me', {
    headers: { cookie: 'sf_sid=valid-s1', 'x-publishable-key': 'pk-store-2' },
  });
  assert.equal(wrongStore.status, 401);

  // Valid customer cookie -> 200, ctx.actor set, cache-control remains no-store.
  const ok = await call(layer, 'GET', '/plugins/accounts/me', {
    headers: { cookie: 'sf_sid=valid-s1' },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, {
    actor: { type: 'customer', id: 'cust_1', sessionId: 'sess_1' },
    tenant: 't1',
    store: 's1',
  });
  assert.equal(ok.headers.get('cache-control'), 'no-store');
});

test('customer route without prepare answers 403 (fail closed) and never runs staff branch', async () => {
  let authCalled = false;
  const route = defineRoute({
    method: 'GET',
    path: '/plugins/accounts/me',
    stages: STAGES,
    policy: { customer: true },
    publicFields: keep,
    handler: async () => ({ body: { ok: true } }),
  });
  const { layer } = makeLayer([route], {
    authenticate: async () => {
      authCalled = true;
      return { id: 'su-1', type: 'staff', superuser: true };
    },
    authenticateCustomer: async () => {
      authCalled = true;
      return { type: 'customer', id: 'cust_1', sessionId: 'sess_1' };
    },
  });
  const res = await call(layer, 'GET', '/plugins/accounts/me', {
    headers: { ...as('su'), cookie: 'sf_sid=valid-s1' },
  });
  assert.equal(res.status, 403);
  assert.equal(res.json.error.code, 'forbidden');
  assert.equal(authCalled, false);
});

test('publishable route with credentials: true attaches optional customer actor and runs anonymously when absent', async () => {
  let authCalls = 0;
  const withCreds = defineRoute({
    method: 'GET',
    path: '/plugins/storefront/session',
    stages: STAGES,
    policy: { publishable: true },
    credentials: true,
    publicFields: keep,
    prepare: stubPrepare(),
    handler: async (ctx) => ({ body: { actor: ctx.actor } }),
  });
  const withoutCreds = defineRoute({
    method: 'GET',
    path: '/plugins/storefront/items',
    stages: STAGES,
    policy: { publishable: true },
    publicFields: keep,
    prepare: stubPrepare(),
    handler: async (ctx) => ({ body: { actor: ctx.actor } }),
  });
  const { layer } = makeLayer([withCreds, withoutCreds], {
    authenticateCustomer: async (input) => {
      authCalls += 1;
      return stubCustomerAuth()(input);
    },
  });

  const anon = await call(layer, 'GET', '/plugins/storefront/session');
  assert.equal(anon.status, 200);
  assert.deepEqual(anon.json, { actor: null });

  const authed = await call(layer, 'GET', '/plugins/storefront/session', {
    headers: { cookie: 'sf_sid=valid-s1' },
  });
  assert.equal(authed.status, 200);
  assert.deepEqual(authed.json, { actor: { type: 'customer', id: 'cust_1', sessionId: 'sess_1' } });

  const callsBeforePlain = authCalls;
  const plain = await call(layer, 'GET', '/plugins/storefront/items', {
    headers: { cookie: 'sf_sid=valid-s1' },
  });
  assert.equal(plain.status, 200);
  assert.deepEqual(plain.json, { actor: null });
  assert.equal(authCalls, callsBeforePlain);
});
