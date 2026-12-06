// @ts-nocheck
// The Razorpay plugin through the real checkout on PostgreSQL, with Razorpay answered by the plugin's fake provider:
// the browser returning first, the signed webhook arriving first, a forged Checkout signature, and the undo of an
// authorized payment by capture then refund when the stock hold is lost.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  checkoutSignature,
  createFakeRazorpay,
  FAKE,
  sign,
} from '../../../../plugins/payment-razorpay/test/support/fake-razorpay.ts';
import { attemptRow, inFuture, outboxNamed, rows, sweepHolds, takeStock } from '../races/helpers.mjs';
import { skipPg } from '../setup/commerce.mjs';
import {
  bootRazorpay,
  completeCheckout as complete,
  ledgerOf,
  ordersOf,
  PLUGIN,
  seedInrCart,
  startCheckout as start,
  webhookUrl,
} from '../support/razorpay-checkout.mjs';
import { waitFor } from '../support/wait.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const HOUR = 60 * 60 * 1000;
const hex = () => randomBytes(4).toString('hex');
const payloadOf = (row) => (typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : row.payload_json);

const checkoutValues = (orderId, paymentId, signature = checkoutSignature(orderId, paymentId)) => ({
  razorpay_payment_id: paymentId,
  razorpay_order_id: orderId,
  razorpay_signature: signature,
});

// A Razorpay webhook body for one payment, posted to the public webhook route.
async function webhook(commerce, payment, { event = 'payment.captured', signature } = {}) {
  const body = JSON.stringify({
    entity: 'event',
    account_id: 'acc_fakeE2E0001',
    event,
    contains: ['payment'],
    payload: { payment: { entity: { ...payment } } },
    created_at: Math.floor(Date.now() / 1000),
  });
  const response = await fetch(webhookUrl(commerce), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': signature ?? sign(FAKE.webhookSecret, body),
      'x-razorpay-event-id': `evt_fake${hex()}`,
    },
    body,
  });
  return { status: response.status, text: await response.text() };
}

const reservationsOf = async (commerce, attemptId) =>
  (await rows(commerce, 'inventory', 'reservations')).filter((row) => row.attempt_id.startsWith(attemptId));

async function placedOnce(commerce, attemptId) {
  const orders = await ordersOf(commerce, attemptId);
  assert.equal(orders.length, 1, 'exactly one order');
  const authorizations = (await ledgerOf(commerce, attemptId)).filter((row) => row.kind === 'authorization');
  assert.equal(authorizations.length, 1, 'one authorization ledger row');
  const placed = (await outboxNamed(commerce, 'order.placed')).filter(
    (row) => payloadOf(row).order_id === orders[0].id,
  );
  assert.equal(placed.length, 1, 'one order.placed event');
  assert.equal((await attemptRow(commerce, attemptId)).state, 'placed');
  return orders[0];
}

test('the Razorpay plugin through checkout on PostgreSQL', {
  skip: skipPg || (!BUNDLE && 'PG_PLUGIN_BUNDLE is not set'),
}, async (t) => {
  const fake = createFakeRazorpay();
  const commerce = await bootRazorpay(t, {
    keyId: FAKE.keyId,
    keySecret: FAKE.keySecret,
    apiBasic: FAKE.apiBasic,
    webhookSecret: FAKE.webhookSecret,
    fetchImpl: fake.fetchImpl,
  });

  await t.test('the browser returns first, then the signed webhook: one order', async () => {
    await commerce.setSetting('orders', 'capture_mode', 'automatic', commerce.hostScope);
    const { cartId } = await seedInrCart(commerce);
    const attemptId = `rzp-browser-${hex()}`;
    const started = await start(commerce, attemptId, cartId);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.state, 'session_open');
    const client = started.body.client;
    assert.equal(client.key_id, FAKE.keyId);
    assert.equal(client.currency, 'INR');
    assert.equal(client.amount, started.body.amount);
    const order = fake.orders.get(client.order_id);
    assert.ok(order, 'the client names the Razorpay order the plugin created');
    assert.equal(order.receipt, `${attemptId}:0`);

    const paid = fake.pay(client.order_id);
    const answer = await complete(commerce, attemptId, checkoutValues(client.order_id, paid.id));
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    assert.equal(fake.payments.get(paid.id).status, 'captured', 'automatic capture captured the payment');

    const late = await webhook(commerce, fake.payments.get(paid.id));
    assert.equal(late.status, 200, late.text);
    const placed = await placedOnce(commerce, attemptId);
    assert.equal(answer.body.id, placed.id);
    const ledger = await ledgerOf(commerce, attemptId);
    assert.deepEqual(
      ledger.filter((row) => row.kind === 'void' || row.kind === 'refund'),
      [],
      'no undo next to the order',
    );
    const captures = ledger.filter((row) => row.kind === 'capture');
    assert.equal(captures.length, 1);
    assert.equal(captures[0].status, 'succeeded');
    assert.equal(captures[0].order_id, placed.id);
    assert.equal(
      fake.to('POST', /\/capture$/).filter((item) => item.path.includes(paid.id)).length,
      1,
      'Razorpay is asked to capture once',
    );
  });

  await t.test('the signed webhook arrives first, then the browser: one order', async () => {
    await commerce.setSetting('orders', 'capture_mode', 'automatic', commerce.hostScope);
    const { cartId } = await seedInrCart(commerce);
    const attemptId = `rzp-webhook-${hex()}`;
    const started = await start(commerce, attemptId, cartId);
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const orderId = started.body.client.order_id;
    const paid = fake.pay(orderId, { status: 'captured', captured: true });

    const delivered = await webhook(commerce, paid);
    assert.equal(delivered.status, 200, delivered.text);
    await waitFor(async () => (await ordersOf(commerce, attemptId)).length === 1, {
      timeout: 10_000,
      interval: 50,
      description: 'the webhook path to place the order',
    });

    const answer = await complete(commerce, attemptId, checkoutValues(orderId, paid.id));
    assert.equal(answer.status, 201, JSON.stringify(answer.body));
    const placed = await placedOnce(commerce, attemptId);
    assert.equal(answer.body.id, placed.id, 'the browser gets the order the webhook placed');
  });

  await t.test(
    'a forged signature declines, keeps the attempt open and the stock held until the hold expires',
    async () => {
      await commerce.setSetting('orders', 'capture_mode', 'automatic', commerce.hostScope);
      const { cartId } = await seedInrCart(commerce, { stock: 1 });
      const attemptId = `rzp-forged-${hex()}`;
      const started = await start(commerce, attemptId, cartId);
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const orderId = started.body.client.order_id;
      const paid = fake.pay(orderId);
      const reads = fake.to('GET', /^\/v1\/payments\//).length;

      const answer = await complete(commerce, attemptId, checkoutValues(orderId, paid.id, 'ab'.repeat(32)));
      assert.equal(answer.status, 202, JSON.stringify(answer.body));
      assert.equal(answer.body.status, 'declined');
      assert.equal(answer.body.code, 'signature_mismatch');
      assert.equal(fake.to('GET', /^\/v1\/payments\//).length, reads, 'nothing is read from Razorpay for a forgery');
      const forgedHook = await webhook(commerce, { ...paid, status: 'captured' }, { signature: 'cd'.repeat(32) });
      assert.equal(forgedHook.status, 400, forgedHook.text);
      assert.deepEqual(await ordersOf(commerce, attemptId), []);
      assert.equal((await attemptRow(commerce, attemptId)).state, 'session_open');
      const held = await reservationsOf(commerce, attemptId);
      assert.ok(held.length > 0 && held.every((row) => row.state === 'held'), 'the stock stays held');

      const swept = await sweepHolds(commerce, inFuture(HOUR));
      assert.equal(swept.error, undefined, JSON.stringify(swept));
      const after = await reservationsOf(commerce, attemptId);
      assert.ok(after.length > 0 && after.every((row) => row.state === 'released'), 'the expired hold is released');
    },
  );

  await t.test(
    'a lost stock hold undoes the authorized payment: void not supported, capture, then refund',
    async () => {
      await commerce.setSetting('orders', 'capture_mode', 'manual', commerce.hostScope);
      const { cartId, variantId } = await seedInrCart(commerce, { stock: 1 });
      const attemptId = `rzp-undo-${hex()}`;
      const started = await start(commerce, attemptId, cartId);
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const orderId = started.body.client.order_id;
      const sessionId = (await attemptRow(commerce, attemptId)).session_id;

      const swept = await sweepHolds(commerce, inFuture(HOUR));
      assert.equal(swept.error, undefined, JSON.stringify(swept));
      const other = await takeStock(commerce, { attemptId: `${attemptId}-other`, variantId });
      assert.equal(other.error, undefined, 'another cart takes the last unit');
      assert.equal(other.result.state, 'held');

      const paid = fake.pay(orderId);
      const answer = await complete(commerce, attemptId, checkoutValues(orderId, paid.id));
      assert.equal(answer.status, 409, JSON.stringify(answer.body));
      assert.deepEqual(await ordersOf(commerce, attemptId), [], 'no order');
      const attempt = await attemptRow(commerce, attemptId);
      assert.equal(attempt.state, 'failed');
      assert.equal(attempt.error_code, 'hold_expired');

      const ledger = await ledgerOf(commerce, attemptId);
      const stepOf = (kind) => ledger.find((row) => row.kind === kind)?.status;
      assert.equal(stepOf('void'), 'not_supported');
      assert.equal(stepOf('capture'), 'succeeded');
      assert.equal(stepOf('refund'), 'succeeded');
      const stored = (await rows(commerce, PLUGIN, 'sessions')).find((row) => row.session_id === sessionId);
      assert.equal(stored.status, 'refunded');

      const payment = fake.payments.get(paid.id);
      assert.equal(payment.status, 'refunded');
      assert.equal(payment.amount_refunded, payment.amount);
      const refunds = fake.to('POST', /\/refund$/).filter((item) => item.path.includes(paid.id));
      assert.equal(refunds.length, 1, 'one refund call');
      const hexKey = createHash('sha256').update(`undo-refund:${attemptId}:0`).digest('hex');
      assert.equal(
        refunds[0].headers['x-refund-idempotency'],
        `${hexKey.slice(0, 8)}-${hexKey.slice(8, 12)}-${hexKey.slice(12, 16)}-${hexKey.slice(16, 20)}-${hexKey.slice(20, 32)}`,
        'the refund carries the idempotency key of the undo refund key',
      );
    },
  );
});
