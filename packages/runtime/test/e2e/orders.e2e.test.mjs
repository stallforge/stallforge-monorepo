import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const fixture = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/pending-payment');

async function boot(t) {
  return bootCommerce(t, { extraPlugins: [fixture] });
}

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

async function seedCart(
  commerce,
  { sku = `ORD-${randomBytes(3).toString('hex')}`, amount = '1999', available = 5, optionId: providedOptionId } = {},
) {
  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Orders Widget',
      handle: `orders-${randomBytes(3).toString('hex')}`,
      price_min_minor: amount,
      available: true,
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount },
  });
  assert.ok(priced.status === 200 || priced.status === 201, await priced.clone().text());
  const stock = await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(stock.status === 200 || stock.status === 201, await stock.clone().text());
  const optionId =
    providedOptionId ??
    (
      await seedManualShipping(commerce, {
        label: 'US Flat',
        amount: '500',
        currency: 'USD',
        estimated_days: 3,
        countries: ['US'],
      })
    ).optionId;
  const cartRes = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;
  const line = await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  assert.ok(line.status === 200 || line.status === 201, await line.clone().text());
  const ship = await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, {
    body: { option_id: optionId },
  });
  assert.ok(ship.status === 200 || ship.status === 201, await ship.clone().text());
  await putCartAddresses(commerce, cartId);
  return { cartId, variantId, amount, optionId };
}

function outboxNamed(commerce, name) {
  const scope = commerce.scope();
  const store = commerce.h.kernel.store;
  return store.transaction(
    (tx) =>
      tx.all('SELECT name, source, payload_json FROM event_outbox WHERE tenant_id = ? AND store_id = ? AND name = ?', [
        scope.tenant,
        scope.store,
        name,
      ]),
    { scope: { tenant_id: scope.tenant, store_id: scope.store } },
  );
}

test('orders core: checkout, pending, capture, purge and draft on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await boot(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  const scope = commerce.scope();
  await defineOrderSeries(commerce);
  await commerce.setSetting('orders', 'capture_mode', 'manual', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('orders', 'mode', 'test', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '500',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });

  // One checkout: states, ledger, transition log and gapless change versions.
  const { cartId } = await seedCart(commerce, { optionId });
  const key = `chk-${randomBytes(4).toString('hex')}`;
  const first = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(first.status, 201, await first.clone().text());
  const order = await first.json();
  assert.equal(order.state, 'open');
  assert.equal(order.payment_state, 'authorized');
  assert.equal(order.series, 'order_test');
  assert.ok(String(order.number).startsWith('TEST-'));
  assert.equal(order.is_test, true);

  const payments = await commerce.readRows('orders', 'payments', { order_id: order.id });
  assert.equal(payments.items.length, 1);
  assert.equal(payments.items[0].kind, 'authorization');

  const transition = await commerce.call('POST', `/plugins/orders/orders/${order.id}/transition`, {
    headers: { 'Idempotency-Key': `tr-${key}` },
    body: { dimension: 'order', to: 'completed', reason: 'done' },
  });
  assert.equal(transition.status, 200, await transition.clone().text());
  const bad = await commerce.call('POST', `/plugins/orders/orders/${order.id}/transition`, {
    headers: { 'Idempotency-Key': `tr-bad-${key}` },
    body: { dimension: 'order', to: 'open' },
  });
  assert.equal(bad.status, 409);

  const changes = await commerce.readRows('orders', 'order_changes', { order_id: order.id });
  const seqs = changes.items.map((row) => Number(row.seq)).sort((a, b) => a - b);
  assert.deepEqual(
    seqs,
    seqs.map((_, i) => i + 1),
  );
  const got = await commerce.call('GET', `/plugins/orders/orders/${order.id}`);
  assert.equal((await got.json()).state, 'completed');

  // Pending payment with extended hold; payment_event opens without announcing an open event.
  const pendingCart = await seedCart(commerce, {
    sku: `PEND-${randomBytes(3).toString('hex')}`,
    optionId,
  });
  const pendingKey = `pend-${randomBytes(4).toString('hex')}`;
  const placedPending = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': pendingKey },
    body: {
      cart_id: pendingCart.cartId,
      payment: { provider: 'pending-payment', token: 'tok_pending' },
    },
  });
  assert.equal(placedPending.status, 201, await placedPending.clone().text());
  const pendingOrder = await placedPending.json();
  assert.deepEqual([pendingOrder.state, pendingOrder.payment_state], ['pending', 'not_paid']);
  const holds = await commerce.readRows('inventory', 'reservations', { attempt_id: pendingKey });
  assert.ok(holds.items.length >= 1);
  assert.ok(holds.items.every((row) => row.hold_kind === 'pending' || row.state === 'held'));
  const pendingPayments = await commerce.readRows('orders', 'payments', { order_id: pendingOrder.id });
  assert.equal(pendingPayments.items.length, 1);
  const sessionId = String(pendingPayments.items[0].provider_ref);
  const placedBeforeOpen = await outboxNamed(commerce, 'order.placed');
  const settle = await commerce.call('POST', '/plugins/pending-payment/settle', {
    headers: { 'Idempotency-Key': `settle-${pendingKey}` },
    body: { session_id: sessionId, status: 'authorized' },
  });
  assert.equal(settle.status, 200, await settle.clone().text());
  const opened = await (await commerce.call('GET', `/plugins/orders/orders/${pendingOrder.id}`)).json();
  assert.deepEqual([opened.state, opened.payment_state], ['open', 'authorized']);
  const placedAfterOpen = await outboxNamed(commerce, 'order.placed');
  assert.equal(placedAfterOpen.length, placedBeforeOpen.length);
  const again = await commerce.callService('orders', 'payment_event', {
    provider: 'pending-payment',
    provider_ref: sessionId,
    status: 'authorized',
  });
  assert.equal(again.applied, false);

  // Capture modes, partial capture and refund.
  for (const [mode, expected] of [
    ['automatic', 'captured'],
    ['manual', 'authorized'],
    ['on_fulfillment', 'authorized'],
  ]) {
    await commerce.setSetting('orders', 'capture_mode', mode, {
      tenantId: scope.tenant,
      storeId: scope.store,
    });
    const cart = await seedCart(commerce, {
      sku: `CM-${mode}-${randomBytes(2).toString('hex')}`,
      optionId,
    });
    const placed = await commerce.call('POST', '/plugins/orders/checkout', {
      headers: { 'Idempotency-Key': `cm-${mode}-${randomBytes(2).toString('hex')}` },
      body: { cart_id: cart.cartId, payment: { provider: 'payment-manual', token: 'test' } },
    });
    assert.equal(placed.status, 201, await placed.clone().text());
    assert.equal((await placed.json()).payment_state, expected, mode);
  }

  await commerce.setSetting('orders', 'capture_mode', 'manual', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  const partialCart = await seedCart(commerce, {
    sku: `PART-${randomBytes(3).toString('hex')}`,
    amount: '1000',
    optionId,
  });
  const partialKey = `part-${randomBytes(4).toString('hex')}`;
  const partialPlaced = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': partialKey },
    body: { cart_id: partialCart.cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(partialPlaced.status, 201, await partialPlaced.clone().text());
  const partialId = (await partialPlaced.json()).id;
  const partial = await commerce.call('POST', `/plugins/orders/orders/${partialId}/capture`, {
    headers: { 'Idempotency-Key': `cap-1-${partialKey}` },
    body: { amount: '100' },
  });
  assert.equal(partial.status, 200, await partial.clone().text());
  assert.equal(
    (await (await commerce.call('GET', `/plugins/orders/orders/${partialId}`)).json()).payment_state,
    'partially_captured',
  );
  await commerce.call('POST', `/plugins/orders/orders/${partialId}/capture`, {
    headers: { 'Idempotency-Key': `cap-2-${partialKey}` },
    body: {},
  });
  const refund = await commerce.call('POST', `/plugins/orders/orders/${partialId}/refund`, {
    headers: { 'Idempotency-Key': `ref-1-${partialKey}` },
    body: { amount: '50' },
  });
  assert.equal(refund.status, 200, await refund.clone().text());
  assert.equal(
    (await (await commerce.call('GET', `/plugins/orders/orders/${partialId}`)).json()).payment_state,
    'partially_refunded',
  );
  const over = await commerce.call('POST', `/plugins/orders/orders/${partialId}/refund`, {
    headers: { 'Idempotency-Key': `ref-2-${partialKey}` },
    body: { amount: '99999999' },
  });
  assert.equal(over.status, 400);

  // Test series and purge: live order survives.
  await commerce.setSetting('orders', 'mode', 'test', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  const testCart = await seedCart(commerce, { sku: `TST-${randomBytes(3).toString('hex')}`, optionId });
  const testOrderRes = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `n-test-${randomBytes(3).toString('hex')}` },
    body: { cart_id: testCart.cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(testOrderRes.status, 201, await testOrderRes.clone().text());
  const testOrder = await testOrderRes.json();
  assert.equal(testOrder.series, 'order_test');

  await commerce.setSetting('orders', 'mode', 'live', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  const liveCart = await seedCart(commerce, { sku: `LIVE-${randomBytes(3).toString('hex')}`, optionId });
  const liveOrderRes = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `n-live-${randomBytes(3).toString('hex')}` },
    body: { cart_id: liveCart.cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(liveOrderRes.status, 201, await liveOrderRes.clone().text());
  const liveOrder = await liveOrderRes.json();
  assert.equal(liveOrder.series, 'order');
  assert.equal(liveOrder.is_test, false);
  assert.notEqual(testOrder.number, liveOrder.number);

  const wrong = await commerce.call('POST', '/plugins/orders/orders/purge-test', {
    headers: { 'Idempotency-Key': `pg-0-${randomBytes(2).toString('hex')}` },
    body: { confirm: 'yes' },
  });
  assert.equal(wrong.status, 400);
  let remaining = true;
  while (remaining) {
    const purged = await commerce.call('POST', '/plugins/orders/orders/purge-test', {
      headers: { 'Idempotency-Key': `pg-${randomBytes(4).toString('hex')}` },
      body: { confirm: 'purge test orders' },
    });
    assert.equal(purged.status, 200, await purged.clone().text());
    remaining = Boolean((await purged.json()).remaining);
  }
  assert.equal((await commerce.call('GET', `/plugins/orders/orders/${testOrder.id}`)).status, 404);
  assert.equal((await commerce.call('GET', `/plugins/orders/orders/${liveOrder.id}`)).status, 200);

  await commerce.setSetting('orders', 'mode', 'test', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  const nextCart = await seedCart(commerce, { sku: `NEXT-${randomBytes(3).toString('hex')}`, optionId });
  const nextRes = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `n-test-2-${randomBytes(3).toString('hex')}` },
    body: { cart_id: nextCart.cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(nextRes.status, 201, await nextRes.clone().text());
  const next = await nextRes.json();
  assert.notEqual(next.number, testOrder.number);

  // Draft converts to an open order.
  const draftCart = await seedCart(commerce, { sku: `DRF-${randomBytes(3).toString('hex')}`, optionId });
  const draftRes = await commerce.call('POST', '/plugins/orders/orders/draft', {
    headers: { 'Idempotency-Key': `d-1-${randomBytes(3).toString('hex')}` },
    body: { cart_id: draftCart.cartId },
  });
  assert.equal(draftRes.status, 201, await draftRes.clone().text());
  const draft = await draftRes.json();
  assert.equal(draft.state, 'draft');
  assert.equal(draft.number, null);
  const levelsBefore = await commerce.readRows('inventory', 'levels', { variant_id: draftCart.variantId });
  const availableBefore = Number(levelsBefore.items[0].available);
  const converted = await commerce.call('POST', `/plugins/orders/orders/${draft.id}/convert`, {
    headers: { 'Idempotency-Key': `d-2-${randomBytes(3).toString('hex')}` },
    body: { payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(converted.status, 200, await converted.clone().text());
  const convertedOrder = await (await commerce.call('GET', `/plugins/orders/orders/${draft.id}`)).json();
  assert.equal(convertedOrder.state, 'open');
  assert.ok(convertedOrder.number);
  const levelsAfter = await commerce.readRows('inventory', 'levels', { variant_id: draftCart.variantId });
  assert.equal(Number(levelsAfter.items[0].available), availableBefore - 1);
  const del = await commerce.call('DELETE', `/plugins/orders/orders/${draft.id}`, {
    headers: { 'Idempotency-Key': `d-3-${randomBytes(3).toString('hex')}` },
  });
  assert.equal(del.status, 409);
});
