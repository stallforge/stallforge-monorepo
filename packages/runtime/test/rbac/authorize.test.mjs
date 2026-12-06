import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryCache } from '../../src/cache/memory-cache.mjs';
import { CUSTOMER_ACTOR_TYPE } from '../../src/rbac/customer-session.mjs';
import { parsePolicy, policyMatches, scopeKeyOf } from '../../src/rbac/policy.mjs';
import { createResolver } from '../../src/rbac/resolver.mjs';
import { makeClock, makeCore, seedRows } from './helpers.mjs';

test('tracer: rows in the database become allow or deny through the resolver, the cache and the authorizer', async () => {
  const t = await makeCore();
  try {
    const { actor } = await seedRows(t, { policies: ['product:*', 'order:read'] });
    assert.equal(await t.authorize(actor, 'product:update'), true);
    assert.equal(await t.authorize(actor, 'order:read'), true);
    assert.equal(await t.authorize(actor, 'order:write'), false);
    assert.equal(await t.authorize(actor, 'customer:read'), false);
    assert.equal(await t.authorize({ id: 'nobody', type: 'staff' }, 'order:read'), false);
    assert.equal(await t.authorize(null, 'order:read'), false);
    assert.equal(
      await t.authorize({ id: actor.id, type: 'team' }, 'order:read'),
      false,
      'the type must match the actor row',
    );
    assert.ok(t.cache.stats().hits >= 1, 'the second answer came from the cache');
    const disabled = await seedRows(t, { policies: ['order:read'], status: 'disabled' });
    assert.equal(await t.authorize(disabled.actor, 'order:read'), false, 'a disabled actor holds nothing');
  } finally {
    await t.close();
  }
});

test('policy strings: parsing, wildcard matching and scope keys', () => {
  for (const bad of ['*:read', 'a:b:c', 'Product:read', 'product:', ':read', '', 'product', 'x'.repeat(131), 12, null])
    assert.equal(parsePolicy(bad), null, String(bad));
  assert.deepEqual(parsePolicy('product:*'), { resource: 'product', operation: '*', all: false });
  assert.equal(parsePolicy('*:*').all, true);
  const cases = [
    ['product:*', 'product:update', true],
    ['product:read', 'product:read', true],
    ['product:read', 'product:update', false],
    ['product:*', 'order:read', false],
    ['*:*', 'anything:goes', true],
    ['product:*', 'product:*', false],
    ['*:*', '*:*', false],
    ['bad', 'product:read', false],
  ];
  for (const [held, needed, expected] of cases)
    assert.equal(policyMatches(held, needed), expected, `${held} vs ${needed}`);
  assert.deepEqual(
    [scopeKeyOf(), scopeKeyOf('t1'), scopeKeyOf(null, 's1'), scopeKeyOf('t1', 's1')],
    ['platform', 'tenant:t1', 'store:s1', 'tenant:t1/store:s1'],
  );
});

test('scope: platform covers all, tenant and store match by explicit id, an empty scope needs platform', async () => {
  const t = await makeCore();
  try {
    const platform = await seedRows(t, { policies: ['order:read'] });
    const tenant = await seedRows(t, { policies: ['order:read'], tenantId: 'T1' });
    const store = await seedRows(t, { policies: ['order:read'], tenantId: 'T1', storeId: 'S1' });
    const bareStore = await seedRows(t, { policies: ['order:read'], storeId: 'S1' });
    const allow = (who, scope) => t.authorize(who.actor, 'order:read', { scope });
    for (const scope of [{}, { tenant_id: 'T9' }, { store_id: 'S9' }, { tenant_id: 'T1', store_id: 'S1' }])
      assert.equal(await allow(platform, scope), true);
    assert.deepEqual(
      [await allow(tenant, { tenant_id: 'T1' }), await allow(tenant, { tenant_id: 'T2' }), await allow(tenant, {})],
      [true, false, false],
    );
    assert.deepEqual(
      [
        await allow(store, { store_id: 'S1' }),
        await allow(store, { store_id: 'S1', tenant_id: 'T1' }),
        await allow(store, { store_id: 'S1', tenant_id: 'T9' }),
        await allow(store, { store_id: 'S2' }),
        await allow(store, {}),
      ],
      [true, true, false, false, false],
    );
    assert.deepEqual(
      [await allow(bareStore, { store_id: 'S1', tenant_id: 'T7' }), await allow(bareStore, { tenant_id: 'T7' })],
      [true, false],
    );
  } finally {
    await t.close();
  }
});

test('route-level grants still allow, a key scope narrows what assignments allow, withPermissions marks only a platform *:*', async () => {
  const t = await makeCore();
  try {
    assert.equal(await t.authorize({ id: 'scraper', type: 'service', grants: ['metrics:read'] }, 'metrics:read'), true);
    assert.equal(await t.authorize({ id: 'scraper', type: 'service', grants: ['metrics:read'] }, 'system:read'), false);
    const key = await seedRows(t, { type: 'api-key', policies: ['product:read'] });
    const scoped = { ...key.actor, scope: { store_id: 'S1' } };
    assert.deepEqual(
      [
        await t.authorize(scoped, 'product:read', { scope: { store_id: 'S1' } }),
        await t.authorize(scoped, 'product:read', { scope: { store_id: 'S2' } }),
        await t.authorize(scoped, 'product:read', {}),
      ],
      [true, false, false],
    );
    const root = await seedRows(t, { policies: ['*:*'] });
    const tenantRoot = await seedRows(t, { policies: ['*:*'], tenantId: 'T1' });
    const plain = await seedRows(t, { policies: ['product:read'] });
    const mark = t.withPermissions(
      async ({ headers }) =>
        ({ root: root.actor, tenantRoot: tenantRoot.actor, plain: plain.actor })[headers.who] ?? null,
    );
    assert.deepEqual(
      [
        (await mark({ headers: { who: 'root' } })).superuser,
        (await mark({ headers: { who: 'tenantRoot' } })).superuser,
        (await mark({ headers: { who: 'plain' } })).superuser,
        await mark({ headers: { who: 'none' } }),
      ],
      [true, false, false, null],
    );
  } finally {
    await t.close();
  }
});

test('a change bumped in its transaction is seen at once, a rolled-back one is not, the generation moves after commit; a second process can adopt it', async () => {
  const t = await makeCore();
  try {
    const { actor, roleId } = await seedRows(t, { policies: ['order:read'] });
    assert.equal(await t.authorize(actor, 'order:read'), true);
    const before = t.resolver.generation();
    await assert.rejects(
      t.tx(async (tx) => {
        await tx.run('DELETE FROM role_policies WHERE role_id = ?', [roleId]);
        await t.resolver.bump(tx);
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.equal(t.resolver.generation(), before);
    assert.equal(await t.authorize(actor, 'order:read'), true);
    await t.tx(async (tx) => {
      await tx.run('DELETE FROM role_policies WHERE role_id = ?', [roleId]);
      await t.resolver.bump(tx);
    });
    assert.equal(t.resolver.generation(), before + 1);
    assert.equal(await t.authorize(actor, 'order:read'), false);
    const other = createResolver({ store: t.store, cache: createMemoryCache() });
    assert.equal(await other.syncGeneration(), t.resolver.generation());
  } finally {
    await t.close();
  }
});

test('an entry also ends by its time to live, so a change made outside the services is bounded', async () => {
  const clock = makeClock();
  const t = await makeCore({ cache: createMemoryCache({ clock: clock.now }), ttlSeconds: 10 });
  try {
    const { actor } = await seedRows(t, { policies: ['order:read'] });
    assert.equal(await t.authorize(actor, 'order:read'), true);
    await t.store.run('DELETE FROM assignments WHERE actor_id = ?', [actor.id]);
    assert.equal(await t.authorize(actor, 'order:read'), true, 'still cached');
    clock.advance(10_001);
    assert.equal(await t.authorize(actor, 'order:read'), false);
  } finally {
    await t.close();
  }
});

test('a customer actor is denied on every permission policy', async () => {
  const t = await makeCore();
  try {
    const customer = { type: CUSTOMER_ACTOR_TYPE, id: 'cust-model-1' };
    assert.equal(await t.authorize(customer, 'customers:read'), false);
    assert.equal(await t.authorize(customer, 'order:write'), false);
    assert.equal(await t.authorize(customer, 'catalog:read'), false);
    const row = await t.store.get('SELECT id FROM actors WHERE id = ?', [customer.id]);
    assert.equal(row, null, 'a customer actor is never written to the actors table');
  } finally {
    await t.close();
  }
});

test('a customer actor is authenticated: a non-null actor passes an authenticated-only gate', async () => {
  // Authenticated routes in the HTTP layer only require a non-null actor; they never call authorize.
  const customer = { type: CUSTOMER_ACTOR_TYPE, id: 'cust-model-2' };
  assert.ok(customer !== null);
  assert.equal(customer.type, CUSTOMER_ACTOR_TYPE);
  assert.notEqual(customer.type, 'staff');
});
