import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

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

async function seedProduct(commerce, titlePrefix) {
  const sku = `PRC-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: `${titlePrefix} ${sku}`,
      handle: `pricing-${randomBytes(3).toString('hex')}`,
      status: 'published',
      price_min_minor: '1000',
      available: true,
      variants: [{ sku, weight_grams: 100, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  return { productId: product.id, variantId: product.variants[0].id, sku };
}

async function seedStock(commerce, variantId, available) {
  const answer = await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(answer.status === 200 || answer.status === 201, await answer.clone().text());
}

async function seedShipping(commerce) {
  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '500',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });
  return optionId;
}

async function makeCart(commerce, variantId, quantity, optionId) {
  const cartRes = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, {
    body: { option_id: optionId },
  });
  await putCartAddresses(commerce, cartId);
  return cartId;
}

async function drainOutbox(commerce) {
  const relay = commerce.h.kernel.services.relay;
  for (let i = 0; i < 20; i += 1) {
    const totals = await relay.tick();
    if ((totals.claimed ?? 0) === 0) break;
  }
}

test('pricing: tiers, quantity rules and price.changed through checkout on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  assert.equal(commerce.h.kernel.store.kind, 'postgres');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await defineOrderSeries(commerce);

  const { productId, variantId } = await seedProduct(commerce, 'Tier Widget');
  await seedStock(commerce, variantId, 20);
  const optionId = await seedShipping(commerce);

  const base = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '1000' },
  });
  assert.equal(base.status, 201, await base.clone().text());
  const tier = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '900', min_quantity: 10 },
  });
  assert.equal(tier.status, 201, await tier.clone().text());

  const cartOne = await makeCart(commerce, variantId, 1, optionId);
  const orderOneRes = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `prc-one-${randomBytes(4).toString('hex')}` },
    body: { cart_id: cartOne, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(orderOneRes.status, 201, await orderOneRes.clone().text());
  const orderOne = await orderOneRes.json();
  assert.equal(orderOne.lines[0].unit_price, '1000');
  assert.equal(orderOne.lines[0].quantity, 1);

  const cartTen = await makeCart(commerce, variantId, 10, optionId);
  const orderTenRes = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `prc-ten-${randomBytes(4).toString('hex')}` },
    body: { cart_id: cartTen, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(orderTenRes.status, 201, await orderTenRes.clone().text());
  const orderTen = await orderTenRes.json();
  assert.equal(orderTen.lines[0].unit_price, '900');
  assert.equal(orderTen.lines[0].line_total, '9000');
  assert.equal(orderTen.lines[0].quantity, 10);

  const rule = await commerce.call('PUT', `/plugins/pricing/quantity-rules/${variantId}`, {
    body: { min: 2, increment: 2 },
  });
  assert.ok(rule.status < 300, await rule.clone().text());

  const beforeRefuse = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  const availableBefore = beforeRefuse.items[0].available;
  const ordersBefore = await commerce.readRows('orders', 'orders', {});
  const orderCountBefore = ordersBefore.items.length;

  const cartBadRes = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartBadRes.status, 201, await cartBadRes.clone().text());
  const cartBad = (await cartBadRes.json()).id;
  const refused = await commerce.call('POST', `/plugins/cart/carts/${cartBad}/lines`, {
    body: { variant_id: variantId, quantity: 3 },
  });
  assert.equal(refused.status, 400, await refused.clone().text());
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error?.code, 'bad_input');
  assert.match(String(refusedBody.error?.message ?? ''), new RegExp(variantId));

  const ordersAfter = await commerce.readRows('orders', 'orders', {});
  assert.equal(ordersAfter.items.length, orderCountBefore);
  const reservations = await commerce.readRows('inventory', 'reservations', {});
  assert.equal(reservations.items.filter((row) => String(row.cart_id ?? '') === cartBad).length, 0);
  const afterRefuse = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  assert.equal(afterRefuse.items[0].available, availableBefore);

  // A second product proves price.changed updates catalog filters and sorts.
  const listed = await seedProduct(commerce, 'Filter Widget');
  await seedStock(commerce, listed.variantId, 5);
  const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: listed.variantId, currency: 'USD', amount: '1500' },
  });
  assert.equal(priced.status, 201, await priced.clone().text());
  await drainOutbox(commerce);

  const filtered = await commerce.call(
    'GET',
    `/plugins/catalog/products?currency=USD&price_min=1400&price_max=1600&sort=price_asc&limit=20`,
  );
  assert.equal(filtered.status, 200, await filtered.clone().text());
  const filterBody = await filtered.json();
  assert.ok(
    filterBody.items.some((item) => item.id === listed.productId),
    'catalog price filter should see the product after price.changed',
  );

  const sorted = await commerce.call('GET', `/plugins/catalog/products?currency=USD&sort=price_asc&limit=50`);
  assert.equal(sorted.status, 200, await sorted.clone().text());
  const sortedBody = await sorted.json();
  const ids = sortedBody.items.map((item) => item.id);
  assert.ok(ids.includes(listed.productId));
  assert.ok(ids.includes(productId));
  assert.ok(
    ids.indexOf(productId) < ids.indexOf(listed.productId),
    'base-priced product should sort before the 1500 product',
  );
});
