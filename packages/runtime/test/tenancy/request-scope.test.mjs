import assert from 'node:assert/strict';
import test from 'node:test';
import { createStoreScopeResolver } from '../../src/tenancy/request-scope.mjs';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';

function makeStore({
  tenants = new Set(['tA', 'tB']),
  stores = new Map([
    ['sA', 'tA'],
    ['sB', 'tB'],
  ]),
} = {}) {
  return {
    async get(sql, params) {
      if (sql.includes('FROM stores s')) {
        const [storeId, tenantId] = params;
        if (tenants.has(tenantId) && stores.get(storeId) === tenantId) return { id: storeId };
        return null;
      }
      if (sql.includes('SELECT tenant_id FROM stores')) {
        const [storeId] = params;
        const tenantId = stores.get(storeId);
        return tenantId ? { tenant_id: tenantId } : null;
      }
      return null;
    },
  };
}

test('createStoreScopeResolver resolves headers, api-key scope, single-store staff, and default scope', async () => {
  const store = makeStore();
  const grants = new Map([
    ['staff-single', { superuser: false, entries: [{ p: 'orders:read', t: 'tB', s: 'sB' }] }],
    [
      'staff-multi',
      {
        superuser: false,
        entries: [
          { p: 'orders:read', t: 'tA', s: 'sA' },
          { p: 'orders:read', t: 'tB', s: 'sB' },
        ],
      },
    ],
  ]);
  const resolve = createStoreScopeResolver({
    store,
    rbac: { resolver: { resolve: async (actor) => grants.get(actor.id) ?? { superuser: false, entries: [] } } },
    requestScope: () => ({ tenant: 'tA', store: 'sA' }),
  });

  const fromHeaders = await resolve({
    headers: { 'x-tenant-id': 'tB', 'x-store-id': 'sB' },
    actor: { id: 'su', type: 'staff', superuser: true },
  });
  assert.equal(fromHeaders.tenantId, 'tB');
  assert.equal(fromHeaders.storeId, 'sB');
  assert.equal(fromHeaders.fromHeaders, true);
  await fromHeaders.verifyActive();

  await assert.rejects(() => resolve({ headers: { 'x-tenant-id': 'tB' }, actor: null }), /together/);
  await assert.rejects(
    () => resolve({ headers: { 'x-tenant-id': 'bad/id', 'x-store-id': 'sB' }, actor: null }),
    /valid/,
  );

  const missingStore = await resolve({
    headers: { 'x-tenant-id': 'tB', 'x-store-id': 'nope' },
    actor: { id: 'su', type: 'staff', superuser: true },
  });
  await assert.rejects(() => missingStore.verifyActive(), /No such active store/);

  const apiKey = await resolve({
    headers: {},
    actor: { id: 'k1', type: 'api-key', scope: { store_id: 'sB' } },
  });
  assert.deepEqual([apiKey.tenantId, apiKey.storeId, apiKey.fromHeaders], ['tB', 'sB', false]);

  const singleStaff = await resolve({
    headers: {},
    actor: { id: 'staff-single', type: 'staff', superuser: false },
  });
  assert.deepEqual([singleStaff.tenantId, singleStaff.storeId], ['tB', 'sB']);

  const multiStaff = await resolve({
    headers: {},
    actor: { id: 'staff-multi', type: 'staff', superuser: false },
  });
  assert.deepEqual([multiStaff.tenantId, multiStaff.storeId], ['tA', 'sA']);

  const platformOnly = createStoreScopeResolver({ store, requestScope: () => PLATFORM_SCOPE });
  assert.deepEqual(await platformOnly({ headers: {}, actor: { id: 'su', type: 'staff', superuser: true } }), {
    tenantId: null,
    storeId: null,
    fromHeaders: false,
  });
});
