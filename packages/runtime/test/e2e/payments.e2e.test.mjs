import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const fakePayment = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../plugin-sdk/fixtures/fake-payment',
);

async function seedCart(commerce, optionId) {
  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Tender Widget',
      handle: `tender-${randomBytes(3).toString('hex')}`,
      price_min_minor: '2500',
      available: true,
      variants: [{ sku: `TND-${randomBytes(3).toString('hex')}`, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const variantId = (await created.json()).variants[0].id;
  const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '2500' },
  });
  assert.ok(priced.status === 200 || priced.status === 201, await priced.clone().text());
  const stock = await commerce.call('PUT', '/plugins/inventory/levels', {
    body: { variant_id: variantId, location_id: 'main', available: 5, manage_inventory: true, allow_backorder: false },
  });
  assert.ok(stock.status === 200 || stock.status === 201, await stock.clone().text());
  const cartRes = await commerce.call('POST', '/plugins/cart/carts', { body: { currency: 'USD', country: 'US' } });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;
  const line = await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  assert.ok(line.status === 200 || line.status === 201, await line.clone().text());
  const ship = await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, { body: { option_id: optionId } });
  assert.ok(ship.status === 200 || ship.status === 201, await ship.clone().text());
  await putCartAddresses(commerce, cartId);
  return { cartId, variantId };
}

async function available(commerce, variantId) {
  const levels = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
  return levels.items.reduce((sum, row) => sum + Number(row.available), 0);
}

const checkout = (commerce, key, cartId, payments) =>
  commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payments },
  });

async function ledgerOf(commerce, orderId) {
  const res = await commerce.call('GET', `/plugins/orders/orders/${orderId}/payments`);
  assert.equal(res.status, 200, await res.clone().text());
  return res.json();
}

async function sessionCount(commerce, plugin) {
  return (await commerce.readRows(plugin, 'sessions')).items.length;
}

test('payments: two providers on one order, void on failure and a refund across tenders on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t, { extraPlugins: [fakePayment] });
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
  await commerce.h.kernel.loader.host.setSecret('fake-payment', 'webhook_secret', 'fake-webhook-secret-for-tests');
  const activated = await commerce.call('POST', '/api/plugins/fake-payment/activate');
  assert.equal(activated.status, 200, await activated.clone().text());
  const scope = commerce.scope();
  const numbers = commerce.h.kernel.services.numbers;
  await numbers.transaction(scope, (tx) =>
    numbers.define(tx, scope, {
      name: 'order_test',
      prefix: 'TEST-',
      include_year: false,
      pad_width: 6,
      start: 1,
      scope_level: 'store',
    }),
  );
  await commerce.setSetting('orders', 'mode', 'test', { tenantId: scope.tenant, storeId: scope.store });
  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '500',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });

  // Two tenders that add up: a fixed manual share and the fake provider taking the rest.
  const { cartId } = await seedCart(commerce, optionId);
  const key = `tnd-${randomBytes(4).toString('hex')}`;
  const tenders = [
    { provider: 'payment-manual', token: 'test', amount: '1000' },
    { provider: 'fake-payment', token: 'tok_ok' },
  ];
  const placed = await checkout(commerce, key, cartId, tenders);
  assert.equal(placed.status, 201, await placed.clone().text());
  const order = await placed.json();
  assert.equal(order.state, 'open');
  assert.equal(order.payment_state, 'captured');
  const fakeShare = BigInt(order.total) - 1000n;
  assert.ok(fakeShare > 0n);

  const ledger = await ledgerOf(commerce, order.id);
  const auths = ledger.items.filter((row) => row.kind === 'authorization');
  assert.deepEqual(auths.map((row) => [row.tender, row.provider, row.amount, row.status]).sort(), [
    [0, 'payment-manual', '1000', 'succeeded'],
    [1, 'fake-payment', String(fakeShare), 'succeeded'],
  ]);
  assert.equal(ledger.summary.total.authorized, order.total);
  assert.equal(ledger.summary.total.captured, order.total);
  for (const row of ledger.items) {
    assert.equal(Object.hasOwn(row, 'token'), false);
  }

  // Replaying the key returns the same order and opens or authorizes nothing new.
  const manualSessions = await sessionCount(commerce, 'payment-manual');
  const fakeSessions = await sessionCount(commerce, 'fake-payment');
  const replay = await checkout(commerce, key, cartId, tenders);
  assert.equal(replay.status, 201, await replay.clone().text());
  assert.equal((await replay.json()).id, order.id);
  assert.equal(await sessionCount(commerce, 'payment-manual'), manualSessions);
  assert.equal(await sessionCount(commerce, 'fake-payment'), fakeSessions);
  assert.equal((await ledgerOf(commerce, order.id)).items.length, ledger.items.length);

  // One refund larger than the last tender's share runs from the last tender back to the first.
  const refund = await commerce.call('POST', `/plugins/orders/orders/${order.id}/refund`, {
    headers: { 'Idempotency-Key': `rf-${randomBytes(4).toString('hex')}` },
    body: { amount: String(fakeShare + 200n) },
  });
  assert.equal(refund.status, 200, await refund.clone().text());
  const refunded = await ledgerOf(commerce, order.id);
  assert.equal(refunded.summary.total.refunded, String(fakeShare + 200n));
  assert.deepEqual(
    refunded.summary.tenders.map((item) => [item.tender, item.provider, item.captured, item.refunded]),
    [
      [0, 'payment-manual', '1000', '200'],
      [1, 'fake-payment', String(fakeShare), String(fakeShare)],
    ],
  );
  const over = await commerce.call('POST', `/plugins/orders/orders/${order.id}/refund`, {
    headers: { 'Idempotency-Key': `rf-${randomBytes(4).toString('hex')}` },
    body: { amount: '801' },
  });
  assert.equal(over.status, 400, await over.clone().text());
  const got = await (await commerce.call('GET', `/plugins/orders/orders/${order.id}`)).json();
  assert.equal(got.payment_state, 'partially_refunded');

  // A declined second tender voids the first, gives the stock back and places no order.
  const failing = await seedCart(commerce, optionId);
  const before = await available(commerce, failing.variantId);
  const ordersBefore = (await commerce.readRows('orders', 'orders')).items.length;
  const failKey = `tnd-${randomBytes(4).toString('hex')}`;
  const failed = await checkout(commerce, failKey, failing.cartId, [
    { provider: 'payment-manual', token: 'test', amount: '1000' },
    { provider: 'fake-payment', token: 'tok_decline' },
  ]);
  const body = await failed.json();
  assert.equal(body.error?.code, 'card_declined', JSON.stringify(body));
  assert.equal(body.error?.details?.tender, 1);
  const voids = (await commerce.readRows('orders', 'payments', { attempt_id: failKey })).items;
  assert.deepEqual(
    voids.map((row) => [row.kind, row.tender, row.provider, row.amount, row.status]),
    [['void', 0, 'payment-manual', '1000', 'succeeded']],
  );
  assert.equal(voids[0].order_id, null);
  assert.equal(await available(commerce, failing.variantId), before);
  assert.equal((await commerce.readRows('orders', 'orders')).items.length, ordersBefore);
});
