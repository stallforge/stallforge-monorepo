import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('thin catalog path: create and read a product on PostgreSQL with scope and deny proofs', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  assert.equal(commerce.h.kernel.store.kind, 'postgres');

  const scope = commerce.scope();
  assert.ok(scope.tenant, 'default tenant scope is set after cutover');
  assert.ok(scope.store, 'default store scope is set after cutover');

  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Trail Bottle',
      handle: 'trail-bottle',
      price_min_minor: '2500',
      available: true,
      variants: [{ sku: `BOTTLE-${randomBytes(3).toString('hex')}`, weight_grams: 400 }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  assert.equal(product.handle, 'trail-bottle');
  assert.equal(product.status, 'published');
  assert.equal(product.variants.length, 1);

  const listed = await commerce.call('GET', '/plugins/catalog/products');
  assert.equal(listed.status, 200);
  const listBody = await listed.json();
  assert.ok(listBody.items.some((item) => item.id === product.id));

  const got = await commerce.call('GET', `/plugins/catalog/products/${product.id}`);
  assert.equal(got.status, 200);
  assert.equal((await got.json()).id, product.id);

  const rows = await commerce.readRows('catalog', 'products');
  assert.ok(rows.items.some((item) => item.id === product.id));

  const otherStoreId = `store_${randomBytes(6).toString('hex')}`;
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
    [otherStoreId, scope.tenant, 'Second store', 'active', new Date().toISOString()],
  );
  const foreign = await commerce.readRows('catalog', 'products', undefined, {
    tenant: scope.tenant,
    store: otherStoreId,
  });
  assert.equal(foreign.items.length, 0, 'a second store scope sees none of the first store products');

  const denied = await commerce.h.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Denied',
      handle: 'denied',
      variants: [{ sku: 'DENIED-1' }],
    },
  });
  // Permission-gated routes refuse missing credentials with 401; 403 is reserved for no-policy and
  // authenticated callers that lack the permission.
  assert.equal(denied.status, 401);

  const variants = await commerce.callService('catalog', 'get_variants', {
    ids: [product.variants[0].id],
  });
  assert.equal(variants.items[0].product_title, 'Trail Bottle');

  const restarted = await commerce.restart();
  assert.equal(restarted.h.kernel.stage.current(), 'commerce');
  const afterRestart = await restarted.call('GET', `/plugins/catalog/products/${product.id}`);
  assert.equal(afterRestart.status, 200);
  assert.equal((await afterRestart.json()).handle, 'trail-bottle');
  await restarted.h.stop();
});
