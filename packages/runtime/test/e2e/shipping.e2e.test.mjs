import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, putCartAddresses, skipPg } from '../setup/commerce.mjs';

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

async function seedCatalog(commerce, amount = '2000') {
  const sku = `SHP-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: `Ship Widget ${sku}`,
      handle: `ship-${randomBytes(3).toString('hex')}`,
      price_min_minor: amount,
      available: true,
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount },
  });
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 50,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  return variantId;
}

async function putZone(commerce, body) {
  const answer = await commerce.call('PUT', '/plugins/shipping-manual/zones', { body });
  assert.equal(answer.status, 201, await answer.clone().text());
  return (await answer.json()).id;
}

async function putOption(commerce, body) {
  const answer = await commerce.call('PUT', '/plugins/shipping-manual/options', { body });
  assert.equal(answer.status, 201, await answer.clone().text());
  return (await answer.json()).id;
}

async function makeCart(commerce, { variantId, quantity, country = 'US', region = null }) {
  const body = { currency: 'USD', country };
  if (region !== null) body.region = region;
  const cartRes = await commerce.call('POST', '/plugins/cart/carts', { body });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity },
  });
  await putCartAddresses(commerce, cartId, {
    country,
    region: region ?? (country === 'US' ? 'US-CA' : null),
    postal_code: country === 'US' ? '95814' : '100-0001',
    city: country === 'US' ? 'Sacramento' : 'Tokyo',
  });
  return cartId;
}

async function placeOrder(commerce, cartId, key) {
  const answer = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(answer.status, 201, await answer.clone().text());
  return answer.json();
}

function shippingTotal(order) {
  return order.shipping_total ?? order.shipping;
}

test('shipping: zones, free-over threshold, pickup and unmatched destination on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await defineOrderSeries(commerce);

  const variantId = await seedCatalog(commerce, '2000');

  const usZoneId = await putZone(commerce, { name: 'United States', countries: ['US'] });
  await putZone(commerce, { name: 'Canada West', countries: ['CA'], regions: ['BC', 'AB'] });

  const flatId = await putOption(commerce, {
    zone_id: usZoneId,
    type: 'flat',
    label: 'US Flat',
    amount: '599',
    currency: 'USD',
    estimated_days: 3,
    sort: 0,
  });
  const freeId = await putOption(commerce, {
    zone_id: usZoneId,
    type: 'free_over',
    label: 'Free over 5000',
    amount: '599',
    currency: 'USD',
    threshold: '5000',
    estimated_days: 5,
    sort: 1,
  });
  const pickupId = await putOption(commerce, {
    zone_id: usZoneId,
    type: 'pickup',
    label: 'Store pickup',
    currency: 'USD',
    location_id: 'main',
    sort: 2,
  });

  // 1) Below the free-over threshold: flat amount on the order.
  const cartBelow = await makeCart(commerce, { variantId, quantity: 2 });
  const shipBelow = await commerce.call('PUT', `/plugins/cart/carts/${cartBelow}/shipping`, {
    body: { option_id: flatId },
  });
  assert.equal(shipBelow.status, 200, await shipBelow.clone().text());
  const snapBelow = await commerce.callService('cart', 'snapshot', { cart_id: cartBelow });
  assert.equal(snapBelow.shipping, '599');
  const orderBelow = await placeOrder(commerce, cartBelow, `shp-below-${randomBytes(3).toString('hex')}`);
  assert.equal(shippingTotal(orderBelow), '599');

  // 2) Raise quantity above the threshold: free-over prices to "0".
  const cartAbove = await makeCart(commerce, { variantId, quantity: 3 });
  const shipAbove = await commerce.call('PUT', `/plugins/cart/carts/${cartAbove}/shipping`, {
    body: { option_id: freeId },
  });
  assert.equal(shipAbove.status, 200, await shipAbove.clone().text());
  const snapAbove = await commerce.callService('cart', 'snapshot', { cart_id: cartAbove });
  assert.equal(snapAbove.subtotal, '6000');
  assert.equal(snapAbove.shipping, '0');
  const orderAbove = await placeOrder(commerce, cartAbove, `shp-above-${randomBytes(3).toString('hex')}`);
  assert.equal(shippingTotal(orderAbove), '0');

  // 3) Pickup: shipping "0"; the selected option id is stored on the snapshot.
  const cartPickup = await makeCart(commerce, { variantId, quantity: 1 });
  const shipPickup = await commerce.call('PUT', `/plugins/cart/carts/${cartPickup}/shipping`, {
    body: { option_id: pickupId },
  });
  assert.equal(shipPickup.status, 200, await shipPickup.clone().text());
  const snapPickup = await commerce.callService('cart', 'snapshot', { cart_id: cartPickup });
  assert.equal(snapPickup.shipping, '0');
  assert.equal(snapPickup.shipping_option_id, pickupId);
  const orderPickup = await placeOrder(commerce, cartPickup, `shp-pickup-${randomBytes(3).toString('hex')}`);
  assert.equal(shippingTotal(orderPickup), '0');

  // 4) Destination no zone covers: option selection refused; snapshot without an option is bad_input.
  const cartNone = await makeCart(commerce, { variantId, quantity: 1, country: 'JP' });
  await assert.rejects(
    () => commerce.callService('cart', 'snapshot', { cart_id: cartNone }),
    (error) => error?.code === 'bad_input' || String(error?.message ?? error).includes('shipping option'),
  );
  const refused = await commerce.call('PUT', `/plugins/cart/carts/${cartNone}/shipping`, {
    body: { option_id: flatId },
  });
  assert.equal(refused.status, 400, await refused.clone().text());
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error?.code, 'bad_input');
  const cartAfter = await commerce.call('GET', `/plugins/cart/carts/${cartNone}`);
  assert.equal(cartAfter.status, 200, await cartAfter.clone().text());
  assert.equal((await cartAfter.json()).shipping_option_id, null);
});
