import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('checkout: place an order on PostgreSQL with replay and failure paths', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  // Keep capture off the placement path so this suite asserts the authorization ledger alone.
  await commerce.setSetting('orders', 'capture_mode', 'manual', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  // Define the live and test order number series for this store.
  const numbers = commerce.h.kernel.services.numbers;
  for (const def of [
    { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
    { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
  ]) {
    await numbers.transaction(scope, (tx) => numbers.define(tx, scope, def));
  }

  const sku = `CHK-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Checkout Widget',
      handle: `checkout-${randomBytes(3).toString('hex')}`,
      price_min_minor: '1999',
      available: true,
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

  const cartRes = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;

  await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity: 2 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, {
    body: { option_id: optionId },
  });
  await putCartAddresses(commerce, cartId);

  const snap = await commerce.callService('cart', 'snapshot', { cart_id: cartId });
  assert.equal(snap.lines[0].unit_price, '1999');

  const key = `chk-${randomBytes(4).toString('hex')}`;
  const first = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(first.status, 201, await first.clone().text());
  const order = await first.json();
  assert.equal(typeof order.number, 'string');
  assert.ok(order.number.length > 0);
  assert.equal(order.state, 'open');
  assert.equal(order.payment_state, 'authorized');
  assert.equal(order.lines.length, 1);
  assert.equal(order.lines[0].title, 'Checkout Widget');
  assert.equal(order.lines[0].sku, sku);
  assert.equal(order.lines[0].unit_price, '1999');
  assert.equal(order.lines[0].quantity, 2);
  assert.equal(order.lines[0].line_total, snap.lines[0].line_total);
  assert.equal(order.lines[0].currency, 'USD');
  assert.equal(order.lines[0].tax_class, 'standard');
  assert.ok(Array.isArray(order.lines[0].tax_lines));
  assert.equal(order.total, snap.total);
  assert.equal(order.snapshot_version, 1);

  const levels = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  assert.equal(levels.items[0].available, 3);

  const reservations = await commerce.readRows('inventory', 'reservations', { attempt_id: key });
  assert.equal(reservations.items.length, 1);
  assert.equal(reservations.items[0].state, 'committed');

  const payments = await commerce.readRows('orders', 'payments', { order_id: order.id });
  assert.equal(payments.items.length, 1);
  assert.equal(payments.items[0].kind, 'authorization');
  assert.equal(payments.items[0].status, 'succeeded');
  assert.equal(typeof payments.items[0].provider_ref, 'string');
  // Token must never be stored on the ledger row.
  assert.equal(JSON.stringify(payments.items[0]).includes('"test"'), false);

  const store = commerce.h.kernel.store;
  const slotScope = { tenant_id: scope.tenant, store_id: scope.store };
  const outbox = await store.transaction(
    (tx) =>
      tx.all('SELECT name, source, payload_json FROM event_outbox WHERE tenant_id = ? AND store_id = ? AND name = ?', [
        scope.tenant,
        scope.store,
        'order.placed',
      ]),
    { scope: slotScope },
  );
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].source, 'orders');
  assert.equal(JSON.parse(outbox[0].payload_json).order_id, order.id);

  const replay = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(replay.status, 201, await replay.clone().text());
  const replayed = await replay.json();
  assert.equal(replayed.id, order.id);

  const levelsAfter = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  assert.equal(levelsAfter.items[0].available, 3);
  const outboxAfter = await store.transaction(
    (tx) =>
      tx.all('SELECT id FROM event_outbox WHERE tenant_id = ? AND store_id = ? AND name = ?', [
        scope.tenant,
        scope.store,
        'order.placed',
      ]),
    { scope: slotScope },
  );
  assert.equal(outboxAfter.length, 1);
  const paymentsAfter = await commerce.readRows('orders', 'payments', { order_id: order.id });
  assert.equal(paymentsAfter.items.length, 1);

  const noKey = await commerce.call('POST', '/plugins/orders/checkout', {
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(noKey.status, 400, await noKey.clone().text());
  const noKeyBody = await noKey.json();
  assert.equal(noKeyBody.error?.code, 'idempotency_key_missing');

  const withTotal = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `tot-${randomBytes(3).toString('hex')}` },
    body: {
      cart_id: cartId,
      total: '1',
      payment: { provider: 'payment-manual', token: 'test' },
    },
  });
  assert.equal(withTotal.status, 400, await withTotal.clone().text());
  assert.equal((await withTotal.json()).error?.code, 'bad_input');

  // Reprice at checkout: change the price table after the cart was built.
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '2500' },
  });
  const cart2 = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  const cart2Id = (await cart2.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cart2Id}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cart2Id}/shipping`, {
    body: { option_id: optionId },
  });
  await putCartAddresses(commerce, cart2Id);
  const repriceKey = `reprice-${randomBytes(3).toString('hex')}`;
  const repriced = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': repriceKey },
    body: { cart_id: cart2Id, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(repriced.status, 201, await repriced.clone().text());
  const order2 = await repriced.json();
  assert.equal(order2.lines[0].unit_price, '2500');

  // Failed authorization: no order, released hold, attempt failed.
  const cart3 = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  const cart3Id = (await cart3.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cart3Id}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cart3Id}/shipping`, {
    body: { option_id: optionId },
  });
  await putCartAddresses(commerce, cart3Id);
  const beforeFail = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  const availableBefore = beforeFail.items[0].available;
  const failKey = `fail-${randomBytes(3).toString('hex')}`;
  const failed = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': failKey },
    body: { cart_id: cart3Id, payment: { provider: 'payment-manual', token: 'tok_fail' } },
  });
  assert.equal(failed.status, 402, await failed.clone().text());
  assert.equal((await failed.json()).error?.code, 'card_declined');

  const afterFail = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  assert.equal(afterFail.items[0].available, availableBefore);

  const failAttempts = await commerce.readRows('orders', 'checkout_attempts', { attempt_id: failKey });
  assert.equal(failAttempts.items.length, 1);
  assert.equal(failAttempts.items[0].state, 'failed');
  assert.equal(failAttempts.items[0].order_id, null);

  const failOrders = await commerce.readRows('orders', 'orders', { attempt_id: failKey });
  assert.equal(failOrders.items.length, 0);

  await commerce.h.stop();
});
