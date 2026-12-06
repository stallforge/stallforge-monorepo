import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const ORIGIN = 'https://shop.example';

async function defineOrderSeries(commerce) {
  const scope = commerce.scope();
  const numbers = commerce.h.kernel.services.numbers;
  for (const def of [
    { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
    { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
  ]) {
    await numbers.transaction(scope, (tx) => numbers.define(tx, scope, def));
  }
}

async function createPublishableKey(commerce, { tenant, store, origins }) {
  const created = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pk-${randomBytes(4).toString('hex')}` },
    body: {
      tenant_id: tenant,
      store_id: store,
      allowed_origins: origins,
      allowed_routes: [],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  return created.json();
}

function browserCall(commerce, method, routePath, { key, origin = ORIGIN, body, headers = {} } = {}) {
  return commerce.h.call(method, routePath, {
    body,
    headers: {
      Origin: origin,
      ...(key ? { 'X-Publishable-Key': key } : {}),
      ...headers,
    },
  });
}

test('read model: public catalog cache hits, event invalidation, TTL and store separation on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  let now = Date.now();
  const commerce = await bootCommerce(t, { clock: () => new Date(now) });
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  const scope = commerce.scope();
  await defineOrderSeries(commerce);
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('orders', 'capture_mode', 'manual', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const otherStoreId = `store_${randomBytes(6).toString('hex')}`;
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
    [otherStoreId, scope.tenant, 'Second store', 'active', new Date().toISOString()],
  );

  const keyA = await createPublishableKey(commerce, {
    tenant: scope.tenant,
    store: scope.store,
    origins: [ORIGIN],
  });
  const keyB = await createPublishableKey(commerce, {
    tenant: scope.tenant,
    store: otherStoreId,
    origins: [ORIGIN],
  });

  const sku = `RM-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Cached Widget',
      handle: `cached-${randomBytes(3).toString('hex')}`,
      price_min_minor: '1999',
      available: true,
      status: 'published',
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '1999' },
  });
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 5,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '599',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });

  const first = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(first.status, 200, await first.clone().text());
  assert.equal(first.headers.get('x-cache'), 'miss');
  const firstBody = await first.json();

  const second = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(second.status, 200, await second.clone().text());
  assert.equal(second.headers.get('x-cache'), 'hit');
  assert.deepEqual(await second.json(), firstBody);

  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '2999' },
  });
  const afterPrice = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(afterPrice.status, 200, await afterPrice.clone().text());
  assert.equal(afterPrice.headers.get('x-cache'), 'miss');
  await afterPrice.json();

  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 2,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  const afterStock = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(afterStock.status, 200, await afterStock.clone().text());
  assert.equal(afterStock.headers.get('x-cache'), 'miss');

  const catsBefore = await browserCall(commerce, 'GET', '/plugins/catalog/store/categories', { key: keyA.key });
  assert.equal(catsBefore.status, 200, await catsBefore.clone().text());
  assert.equal(catsBefore.headers.get('x-cache'), 'miss');
  const emptyCats = await catsBefore.json();
  assert.equal(emptyCats.items.length, 0);
  const catsHit = await browserCall(commerce, 'GET', '/plugins/catalog/store/categories', { key: keyA.key });
  assert.equal(catsHit.headers.get('x-cache'), 'hit');

  const category = await commerce.call('POST', '/plugins/catalog/categories', {
    body: { name: 'Widgets', handle: `widgets-${randomBytes(2).toString('hex')}` },
  });
  assert.equal(category.status, 201, await category.clone().text());
  const catsAfter = await browserCall(commerce, 'GET', '/plugins/catalog/store/categories', { key: keyA.key });
  assert.equal(catsAfter.status, 200, await catsAfter.clone().text());
  assert.equal(catsAfter.headers.get('x-cache'), 'miss');
  const catsBody = await catsAfter.json();
  assert.equal(catsBody.items.length, 1);
  assert.equal(catsBody.items[0].id, (await category.json()).id);

  const warm = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(warm.headers.get('x-cache'), 'miss');
  const warmHit = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(warmHit.headers.get('x-cache'), 'hit');
  now += 61_000;
  const afterTtl = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(afterTtl.status, 200, await afterTtl.clone().text());
  assert.equal(afterTtl.headers.get('x-cache'), 'miss');

  const storeBFirst = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyB.key });
  assert.equal(storeBFirst.status, 200, await storeBFirst.clone().text());
  assert.equal(storeBFirst.headers.get('x-cache'), 'miss');
  const storeBBody = await storeBFirst.json();
  assert.equal(
    storeBBody.items.some((item) => item.id === product.id),
    false,
  );
  const storeBSecond = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyB.key });
  assert.equal(storeBSecond.headers.get('x-cache'), 'hit');

  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '3999' },
  });
  const storeAAfter = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key });
  assert.equal(storeAAfter.headers.get('x-cache'), 'miss');
  const storeBStill = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyB.key });
  assert.equal(storeBStill.headers.get('x-cache'), 'hit');

  const cartRes = await browserCall(commerce, 'POST', '/plugins/cart/store/carts', {
    key: keyA.key,
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  assert.equal(cartRes.headers.get('x-cache'), null);
  const cartToken = cartRes.headers.get('x-cart-token');
  const cartId = (await cartRes.json()).id;

  await browserCall(commerce, 'PUT', `/plugins/cart/store/carts/${cartId}/lines/${variantId}`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
    body: { quantity: 1 },
  });
  await browserCall(commerce, 'PUT', `/plugins/cart/store/carts/${cartId}/addresses`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
    body: {
      email: 'buyer@example.com',
      shipping_address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main St',
        city: 'Sacramento',
        region: 'US-CA',
        postal_code: '95814',
        country: 'US',
      },
      billing_address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main St',
        city: 'Sacramento',
        region: 'US-CA',
        postal_code: '95814',
        country: 'US',
      },
    },
  });
  await browserCall(commerce, 'PUT', `/plugins/cart/store/carts/${cartId}/shipping`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
    body: { option_id: optionId },
  });

  const checkout = await browserCall(commerce, 'POST', '/plugins/orders/store/checkout', {
    key: keyA.key,
    headers: { 'Idempotency-Key': `rm-chk-${randomBytes(4).toString('hex')}` },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(checkout.status, 201, await checkout.clone().text());
  assert.equal(checkout.headers.get('x-cache'), null);
  const order = await checkout.json();
  assert.equal(order.subtotal, '3999');

  const lookup = await browserCall(commerce, 'POST', '/plugins/orders/store/lookup', {
    key: keyA.key,
    body: { number: order.number, email: 'buyer@example.com' },
  });
  assert.equal(lookup.status, 200, await lookup.clone().text());
  assert.equal(lookup.headers.get('x-cache'), null);
});
