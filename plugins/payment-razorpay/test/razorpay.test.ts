import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { runSlotSuite } from '#sdk/slot-suites';
import { checkoutSignature, createFakeRazorpay, FAKE, type FakeRazorpay } from './support/fake-razorpay.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'payment-razorpay';
const ORDERS = /^\/v1\/orders$/;
const PAYMENT = /^\/v1\/payments\/[A-Za-z0-9_]+$/;
const CAPTURE = /\/capture$/;
const REFUND = /\/refund$/;

type Ctx = {
  fake: FakeRazorpay;
  host: any;
  call: (handler: string, input: Record<string, unknown>) => Promise<any>;
  errors: string[];
};

async function open(t: TestContext, { keyId = FAKE.keyId as string | null } = {}): Promise<Ctx> {
  const fake = createFakeRazorpay();
  const host = await createTestkitAdapter().create({ network: { fetchImpl: fake.fetchImpl } });
  t.after(() => host.close());
  const loaded = await host.load(dir);
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  if (keyId !== null) host.setSetting(PLUGIN, 'key_id', keyId);
  host.setSecret(PLUGIN, 'key_secret', FAKE.keySecret);
  host.setSecret(PLUGIN, 'api_basic', FAKE.apiBasic);
  host.setSecret(PLUGIN, 'webhook_secret', FAKE.webhookSecret);
  const errors: string[] = [];
  const call = async (handler: string, input: Record<string, unknown>) => {
    try {
      return await host.callHandler(PLUGIN, handler, input);
    } catch (error) {
      errors.push(`${(error as { code?: string }).code}: ${(error as Error).message}`);
      throw error;
    }
  };
  return { fake, host, call, errors };
}

const refused = (code: string) => (error: { code?: string }) => {
  assert.equal(error.code, code);
  return true;
};

const SESSION = {
  order_id: '0190b3f2-7a1c-7c3e-9a55-3f1e2d4c5b6a:0',
  amount: '29900',
  currency: 'INR',
  capture_method: 'automatic',
  test_mode: true,
};

async function openSession(ctx: Ctx, extra: Record<string, unknown> = {}) {
  return ctx.call('createSession', { ...SESSION, ...extra });
}

function payload(orderId: string, paymentId: string, signature = checkoutSignature(orderId, paymentId)) {
  return { razorpay_payment_id: paymentId, razorpay_order_id: orderId, razorpay_signature: signature };
}

async function paidSession(
  ctx: Ctx,
  { capture_method = 'automatic', payment = {} as Record<string, unknown>, order_id = SESSION.order_id } = {},
) {
  const made = await openSession(ctx, { capture_method, order_id });
  const orderId = made.client.order_id;
  const paid = ctx.fake.pay(orderId, payment);
  const answer = await ctx.call('authorize', {
    session_id: made.session_id,
    provider_payload: payload(orderId, paid.id),
  });
  return { made, paid, answer, orderId };
}

function idempotencyKey(refundKey: string) {
  const hex = createHash('sha256').update(refundKey).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

// ---- createSession -------------------------------------------------------------------------------------------------

test('createSession opens one Razorpay order with a JSON integer amount and returns only public client values', async (t) => {
  const ctx = await open(t);
  const made = await openSession(ctx);
  assert.equal(made.status, 'created');
  assert.match(made.session_id, /^ps_[A-Za-z0-9]+$/);
  const order = ctx.fake.lastOrder();
  assert.deepEqual(made.client, { key_id: FAKE.keyId, order_id: order.id, amount: '29900', currency: 'INR' });
  const [sent] = ctx.fake.to('POST', ORDERS);
  assert.ok(sent);
  assert.equal(sent.url, 'https://api.razorpay.com/v1/orders');
  assert.equal(sent.headers['content-type'], 'application/json');
  assert.equal(sent.headers.authorization, `Basic ${FAKE.apiBasic}`, 'the host filled the secret placeholder');
  assert.deepEqual(JSON.parse(sent.body ?? ''), { amount: 29900, currency: 'INR', receipt: SESSION.order_id });
  const status = await ctx.call('getStatus', { session_id: made.session_id });
  assert.deepEqual(status, {
    session_id: made.session_id,
    order_id: SESSION.order_id,
    status: 'created',
    amount: '29900',
    currency: 'INR',
    captured: '0',
  });
  const events = ctx.host.emitted().filter((item: any) => item.name === 'payment.status_changed');
  assert.deepEqual(
    events.map((item: any) => item.payload),
    [{ session_id: made.session_id, status: 'created' }],
  );
});

test('createSession refuses a receipt that is too long or not printable ASCII, a currency other than INR, and a bad amount', async (t) => {
  const ctx = await open(t);
  await assert.rejects(openSession(ctx, { order_id: 'x'.repeat(41) }), refused('bad_input'));
  await assert.rejects(openSession(ctx, { order_id: 'attempt-é' }), refused('bad_input'));
  await assert.rejects(openSession(ctx, { order_id: '' }), refused('bad_input'));
  await assert.rejects(openSession(ctx, { currency: 'USD' }), refused('bad_input'));
  await assert.rejects(openSession(ctx, { amount: '0' }), refused('bad_input'));
  await assert.rejects(openSession(ctx, { amount: '12.5' }), refused('bad_input'));
  assert.equal(ctx.fake.sent.length, 0);
  assert.equal((await openSession(ctx, { order_id: 'y'.repeat(40) })).status, 'created');
});

test('createSession refuses a key that does not match the mode, and a missing key, before calling Razorpay', async (t) => {
  const live = await open(t, { keyId: FAKE.liveKeyId });
  await assert.rejects(openSession(live, { test_mode: true }), refused('not_configured'));
  const test = await open(t);
  await assert.rejects(openSession(test, { test_mode: false }), refused('not_configured'));
  await assert.rejects(
    test.call('createSession', { ...SESSION, test_mode: undefined, order_id: 'no-mode' }),
    refused('not_configured'),
  );
  const missing = await open(t, { keyId: null });
  await assert.rejects(openSession(missing), refused('not_configured'));
  assert.equal(live.fake.sent.length + test.fake.sent.length + missing.fake.sent.length, 0);
  assert.equal((await openSession(live, { test_mode: false })).status, 'created');
});

test('a repeated createSession returns the stored session without a second Razorpay order', async (t) => {
  const ctx = await open(t);
  const first = await openSession(ctx);
  const again = await openSession(ctx);
  assert.deepEqual(again, first);
  assert.equal(ctx.fake.to('POST', ORDERS).length, 1);
  await assert.rejects(openSession(ctx, { amount: '30000' }), refused('conflict'));
});

test('two concurrent createSession calls for one order reach Razorpay once; the loser answers conflict', async (t) => {
  const ctx = await open(t);
  const results = await Promise.allSettled([openSession(ctx), openSession(ctx)]);
  assert.equal(ctx.fake.to('POST', ORDERS).length, 1);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  const lost = results.find((item) => item.status === 'rejected') as PromiseRejectedResult;
  assert.equal(lost.reason.code, 'conflict');
});

test('a receipt Razorpay already holds is a conflict, and a failed order call leaves no session behind', async (t) => {
  const ctx = await open(t);
  ctx.fake.seedOrder(SESSION.order_id);
  await assert.rejects(openSession(ctx), refused('conflict'));
  ctx.fake.fault('POST', ORDERS, 'status', { status: 503, body: { error: { code: 'SERVER_ERROR' } } });
  await assert.rejects(openSession(ctx, { order_id: 'retry-later' }), refused('unavailable'));
  const retried = await openSession(ctx, { order_id: 'retry-later' });
  assert.equal(retried.status, 'created');
});

test('wrong credentials are not_configured and the Razorpay error text is not passed on', async (t) => {
  const ctx = await open(t);
  ctx.host.setSecret(PLUGIN, 'api_basic', Buffer.from('rzp_test_fakeKeyId0001:wrong-secret').toString('base64'));
  await assert.rejects(openSession(ctx), (error: Error & { code?: string }) => {
    assert.equal(error.code, 'not_configured');
    assert.doesNotMatch(error.message, /Authentication failed/);
    return true;
  });
});

// ---- encoding ------------------------------------------------------------------------------------------------------

test('every Razorpay request goes to the one declared host with a JSON body whose amount is an integer', async (t) => {
  const ctx = await open(t);
  const { made } = await paidSession(ctx, { capture_method: 'manual' });
  await ctx.call('capture', { session_id: made.session_id });
  await ctx.call('refund', { session_id: made.session_id, amount: '100', refund_key: 'k-encoding-0001' });
  const withBody = ctx.fake.sent.filter((item) => item.body !== undefined);
  assert.equal(withBody.length, 3, 'order, capture and refund');
  for (const item of ctx.fake.sent) assert.equal(new URL(item.url).hostname, 'api.razorpay.com');
  for (const item of withBody) {
    assert.equal(item.headers['content-type'], 'application/json');
    const amount = JSON.parse(item.body ?? '').amount;
    assert.ok(Number.isSafeInteger(amount), `${item.path} sent amount ${amount}`);
  }
});

// ---- authorize -----------------------------------------------------------------------------------------------------

test('authorize checks the signature against the stored order id, then reads the payment back and captures it', async (t) => {
  const ctx = await open(t);
  const { made, paid, answer } = await paidSession(ctx);
  assert.deepEqual(answer, { status: 'captured', code: null, redirect_url: null });
  assert.equal(ctx.fake.to('GET', PAYMENT).length, 1);
  const [capture] = ctx.fake.to('POST', CAPTURE);
  assert.ok(capture);
  assert.deepEqual(JSON.parse(capture.body ?? ''), { amount: 29900, currency: 'INR' });
  assert.equal(ctx.fake.payments.get(paid.id)?.status, 'captured');
  assert.deepEqual(await ctx.call('getStatus', { session_id: made.session_id }), {
    session_id: made.session_id,
    order_id: SESSION.order_id,
    status: 'captured',
    amount: '29900',
    currency: 'INR',
    captured: '29900',
  });
  const before = ctx.fake.sent.length;
  assert.deepEqual(
    await ctx.call('authorize', { session_id: made.session_id, provider_payload: payload(paid.order_id, paid.id) }),
    { status: 'captured', code: null, redirect_url: null },
  );
  assert.equal(ctx.fake.sent.length, before, 'a repeat answers the stored result');
});

test('manual capture: authorize stops at authorized and makes no capture call', async (t) => {
  const ctx = await open(t);
  const { answer } = await paidSession(ctx, { capture_method: 'manual' });
  assert.deepEqual(answer, { status: 'authorized', code: null, redirect_url: null });
  assert.equal(ctx.fake.to('POST', CAPTURE).length, 0);
});

test('a signature made with the payload order id instead of the stored one is declined, not card_declined', async (t) => {
  const ctx = await open(t);
  const made = await openSession(ctx);
  const attacker = ctx.fake.seedOrder('attacker-receipt');
  const theirs = ctx.fake.pay(String(attacker.id));
  const forged = payload(String(attacker.id), theirs.id);
  assert.deepEqual(await ctx.call('authorize', { session_id: made.session_id, provider_payload: forged }), {
    status: 'declined',
    code: 'signature_mismatch',
    redirect_url: null,
  });
  const wrong = payload(made.client.order_id, theirs.id, 'ab'.repeat(32));
  assert.equal(
    (await ctx.call('authorize', { session_id: made.session_id, provider_payload: wrong })).code,
    'signature_mismatch',
  );
  assert.equal(ctx.fake.to('GET', PAYMENT).length, 0, 'nothing is fetched before the signature holds');
  assert.equal((await ctx.call('getStatus', { session_id: made.session_id })).status, 'created');
});

test('a payment of another order is declined with verification_failed even with a valid signature', async (t) => {
  const ctx = await open(t);
  const made = await openSession(ctx);
  const other = ctx.fake.seedOrder('other-receipt');
  const theirs = ctx.fake.pay(String(other.id));
  const signed = payload(made.client.order_id, theirs.id);
  assert.deepEqual(await ctx.call('authorize', { session_id: made.session_id, provider_payload: signed }), {
    status: 'declined',
    code: 'verification_failed',
    redirect_url: null,
  });
});

test('a failed payment is card_declined; a payment that is not finished yet keeps the attempt open', async (t) => {
  const ctx = await open(t);
  const failed = await paidSession(ctx, { payment: { status: 'failed' } });
  assert.deepEqual(failed.answer, { status: 'declined', code: 'card_declined', redirect_url: null });
  const unfinished = await paidSession(ctx, { order_id: 'attempt-unfinished:0', payment: { status: 'created' } });
  assert.deepEqual(unfinished.answer, { status: 'declined', code: 'verification_failed', redirect_url: null });
});

test('a paid amount that differs from the session is reported by getStatus and is not captured', async (t) => {
  const ctx = await open(t);
  const { made, answer } = await paidSession(ctx, { payment: { amount: 100 } });
  assert.deepEqual(answer, { status: 'authorized', code: null, redirect_url: null });
  assert.equal(ctx.fake.to('POST', CAPTURE).length, 0);
  const status = await ctx.call('getStatus', { session_id: made.session_id });
  assert.equal(status.amount, '100');
  assert.equal(status.currency, 'INR');
});

test('authorize refuses a missing or malformed payload, and a token is answered with the stored status', async (t) => {
  const ctx = await open(t);
  const made = await openSession(ctx);
  await assert.rejects(ctx.call('authorize', { session_id: made.session_id }), refused('bad_input'));
  await assert.rejects(
    ctx.call('authorize', { session_id: made.session_id, provider_payload: { razorpay_payment_id: 'pay_1' } }),
    refused('bad_input'),
  );
  await assert.rejects(
    ctx.call('authorize', {
      session_id: made.session_id,
      provider_payload: { razorpay_payment_id: 'pay 1', razorpay_order_id: 'o', razorpay_signature: 'zz' },
    }),
    refused('bad_input'),
  );
  assert.deepEqual(await ctx.call('authorize', { session_id: made.session_id, token: 'tok_ok' }), {
    status: 'created',
    code: null,
    redirect_url: null,
  });
  await assert.rejects(ctx.call('authorize', { session_id: 'ps_missing', token: 'x' }), refused('not_found'));
  assert.equal(ctx.fake.to('GET', PAYMENT).length, 0);
});

// ---- capture and void ----------------------------------------------------------------------------------------------

test('capture takes the whole authorized amount once; a different amount is bad_input', async (t) => {
  const ctx = await open(t);
  const { made } = await paidSession(ctx, { capture_method: 'manual' });
  await assert.rejects(ctx.call('capture', { session_id: made.session_id, amount: '100' }), refused('bad_input'));
  assert.equal(ctx.fake.to('POST', CAPTURE).length, 0);
  assert.deepEqual(await ctx.call('capture', { session_id: made.session_id }), {
    status: 'captured',
    captured: '29900',
  });
  assert.deepEqual(await ctx.call('capture', { session_id: made.session_id, amount: '29900' }), {
    status: 'captured',
    captured: '29900',
  });
  assert.equal(ctx.fake.to('POST', CAPTURE).length, 1);
  const fresh = await openSession(ctx, { order_id: 'never-paid' });
  await assert.rejects(ctx.call('capture', { session_id: fresh.session_id }), refused('bad_input'));
});

test('capture of a payment Razorpay already captured settles to captured after one read', async (t) => {
  const ctx = await open(t);
  const { made, paid } = await paidSession(ctx, { capture_method: 'manual' });
  const stored = ctx.fake.payments.get(paid.id);
  if (stored) stored.status = 'captured';
  assert.deepEqual(await ctx.call('capture', { session_id: made.session_id }), {
    status: 'captured',
    captured: '29900',
  });
});

test('voidPayment is not_supported once Razorpay holds money, and cancels an unpaid session locally', async (t) => {
  const ctx = await open(t);
  const { made } = await paidSession(ctx, { capture_method: 'manual' });
  const before = ctx.fake.sent.length;
  await assert.rejects(ctx.call('voidPayment', { session_id: made.session_id }), refused('not_supported'));
  const unpaid = await openSession(ctx, { order_id: 'unpaid-0001' });
  const afterOpen = ctx.fake.sent.length;
  assert.deepEqual(await ctx.call('voidPayment', { session_id: unpaid.session_id }), { status: 'canceled' });
  assert.equal(ctx.fake.sent.length, afterOpen, 'canceling an unpaid session calls nothing');
  assert.equal(afterOpen - before, 1, 'only the second order was created');
  await assert.rejects(ctx.call('voidPayment', { session_id: 'ps_missing' }), refused('not_found'));
});

// ---- refund --------------------------------------------------------------------------------------------------------

test('refund sends the amount and an X-Refund-Idempotency key derived from the refund key, once per key', async (t) => {
  const ctx = await open(t);
  const { made } = await paidSession(ctx);
  const key = 'undo-refund:0190b3f2-7a1c-7c3e-9a55-3f1e2d4c5b6a:0';
  assert.deepEqual(await ctx.call('refund', { session_id: made.session_id, amount: '29900', refund_key: key }), {
    status: 'refunded',
    refunded: '29900',
  });
  const [sent] = ctx.fake.to('POST', REFUND);
  assert.ok(sent);
  assert.deepEqual(JSON.parse(sent.body ?? ''), { amount: 29900 });
  assert.equal(sent.headers['x-refund-idempotency'], idempotencyKey(key));
  assert.match(
    sent.headers['x-refund-idempotency'] ?? '',
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  );
  assert.deepEqual(await ctx.call('refund', { session_id: made.session_id, amount: '29900', refund_key: key }), {
    status: 'refunded',
    refunded: '29900',
  });
  assert.equal(ctx.fake.to('POST', REFUND).length, 1, 'a finished key answers the first result');
  assert.equal((await ctx.call('getStatus', { session_id: made.session_id })).status, 'refunded');
});

test('partial refunds keep the session captured; each key gets its own idempotency key; more than held is refused', async (t) => {
  const ctx = await open(t);
  const { made } = await paidSession(ctx);
  const first = await ctx.call('refund', { session_id: made.session_id, amount: '10000', refund_key: 'part-0001' });
  assert.deepEqual(first, { status: 'captured', refunded: '10000' });
  await assert.rejects(
    ctx.call('refund', { session_id: made.session_id, amount: '19901', refund_key: 'part-0002' }),
    refused('refund_rejected'),
  );
  const second = await ctx.call('refund', { session_id: made.session_id, amount: '19900', refund_key: 'part-0003' });
  assert.deepEqual(second, { status: 'refunded', refunded: '19900' });
  const keys = ctx.fake.to('POST', REFUND).map((item) => item.headers['x-refund-idempotency']);
  assert.deepEqual(keys, [idempotencyKey('part-0001'), idempotencyKey('part-0003')]);
});

test('refund of a payment that is not captured is refund_rejected and calls nothing', async (t) => {
  const ctx = await open(t);
  const { made } = await paidSession(ctx, { capture_method: 'manual' });
  const before = ctx.fake.sent.length;
  await assert.rejects(
    ctx.call('refund', { session_id: made.session_id, amount: '100', refund_key: 'early-0001' }),
    refused('refund_rejected'),
  );
  assert.equal(ctx.fake.sent.length, before);
  await assert.rejects(
    ctx.call('refund', { session_id: 'ps_missing', amount: '1', refund_key: 'k' }),
    refused('not_found'),
  );
});

test('a refund whose answer was lost is confirmed from the payment on retry and never sent twice', async (t) => {
  const ctx = await open(t);
  const { made, paid } = await paidSession(ctx);
  ctx.fake.fault('POST', REFUND, 'lose-answer');
  await assert.rejects(ctx.call('refund', { session_id: made.session_id, amount: '5000', refund_key: 'lost-0001' }));
  assert.equal(ctx.fake.payments.get(paid.id)?.amount_refunded, 5000, 'Razorpay did refund');
  assert.deepEqual(await ctx.call('refund', { session_id: made.session_id, amount: '5000', refund_key: 'lost-0001' }), {
    status: 'captured',
    refunded: '5000',
  });
  assert.equal(ctx.fake.to('POST', REFUND).length, 1);
  assert.equal(ctx.fake.payments.get(paid.id)?.amount_refunded, 5000);
});

test('a refund that never reached Razorpay is sent again on retry with the same key and the same body', async (t) => {
  const ctx = await open(t);
  const { made, paid } = await paidSession(ctx);
  ctx.fake.fault('POST', REFUND, 'before');
  await assert.rejects(ctx.call('refund', { session_id: made.session_id, amount: '5000', refund_key: 'again-0001' }));
  assert.equal(ctx.fake.payments.get(paid.id)?.amount_refunded, 0);
  assert.deepEqual(
    await ctx.call('refund', { session_id: made.session_id, amount: '5000', refund_key: 'again-0001' }),
    {
      status: 'captured',
      refunded: '5000',
    },
  );
  const sent = ctx.fake.to('POST', REFUND);
  assert.equal(sent.length, 2);
  assert.equal(sent[0]?.headers['x-refund-idempotency'], sent[1]?.headers['x-refund-idempotency']);
  assert.equal(sent[0]?.body, sent[1]?.body);
  assert.equal(ctx.fake.payments.get(paid.id)?.amount_refunded, 5000);
});

// ---- status --------------------------------------------------------------------------------------------------------

test('completeAction refreshes the stored status with one payment read; without a payment it calls nothing', async (t) => {
  const ctx = await open(t);
  const fresh = await openSession(ctx, { order_id: 'no-payment-yet' });
  assert.deepEqual(await ctx.call('completeAction', { session_id: fresh.session_id }), { status: 'created' });
  assert.equal(ctx.fake.to('GET', PAYMENT).length, 0);
  const { made, paid } = await paidSession(ctx, { capture_method: 'manual' });
  const stored = ctx.fake.payments.get(paid.id);
  if (stored) stored.status = 'captured';
  const reads = ctx.fake.to('GET', PAYMENT).length;
  assert.deepEqual(await ctx.call('completeAction', { session_id: made.session_id }), { status: 'captured' });
  assert.equal(ctx.fake.to('GET', PAYMENT).length, reads + 1);
  assert.equal((await ctx.call('getStatus', { session_id: made.session_id })).captured, '29900');
});

// ---- secrets -------------------------------------------------------------------------------------------------------

test('no secret, authorization header or signature appears in logs, audit, events, errors or stored rows', async (t) => {
  const ctx = await open(t);
  const { made, paid, orderId } = await paidSession(ctx, { capture_method: 'manual' });
  await ctx.call('capture', { session_id: made.session_id });
  await ctx.call('refund', { session_id: made.session_id, amount: '100', refund_key: 'scan-0001' });
  await ctx.call('authorize', {
    session_id: made.session_id,
    provider_payload: payload(orderId, paid.id, 'cd'.repeat(32)),
  });
  ctx.host.setSecret(PLUGIN, 'api_basic', Buffer.from('rzp_test_fakeKeyId0001:wrong-secret').toString('base64'));
  await assert.rejects(openSession(ctx, { order_id: 'scan-wrong-key' }));
  const fake = ctx.host.host;
  const scope = { tenant: 'tenant-test', store: 'store-test' };
  const rows = ['sessions', 'refunds', 'webhook_events'].map(
    (table) => fake.store.execute(scope, PLUGIN, 'list', { table, limit: 200 }).items,
  );
  const everything = JSON.stringify({
    logs: fake.logs,
    audit: fake.audit,
    emitted: ctx.host.emitted(),
    errors: ctx.errors,
    rows,
  });
  for (const secret of [FAKE.keySecret, FAKE.webhookSecret, FAKE.apiBasic, 'wrong-secret']) {
    assert.equal(everything.includes(secret), false, 'a secret value leaked');
  }
  assert.equal(everything.includes(checkoutSignature(orderId, paid.id)), false, 'a signature leaked');
  assert.doesNotMatch(everything, /Basic /);
});

// ---- slot suite ----------------------------------------------------------------------------------------------------

// The shared payment cases speak USD, a plain token and a generic payload. This harness translates them into what
// a Razorpay session takes (INR, test mode, the signed Checkout triple) and translates INR back for comparison, so
// every case still checks the plugin's own answer.
test('the payment slot suite passes with Razorpay inputs', async () => {
  const fake = createFakeRazorpay();
  const report = await runSlotSuite('payment', dir, {
    allowRelative: true,
    network: { fetchImpl: fake.fetchImpl },
    afterLoad: (_loaded: any, fixture: any) => {
      fake.reset();
      fixture.host.setSetting(PLUGIN, 'key_id', FAKE.keyId);
      fixture.host.setSecret(PLUGIN, 'key_secret', FAKE.keySecret);
      fixture.host.setSecret(PLUGIN, 'api_basic', FAKE.apiBasic);
      fixture.host.setSecret(PLUGIN, 'webhook_secret', FAKE.webhookSecret);
      const original = fixture.host.callHandler.bind(fixture.host);
      fixture.host.callHandler = async (plugin: string, handler: string, input: any) => {
        let sent = input;
        if (handler === 'createSession') sent = { ...input, currency: 'INR', test_mode: true };
        if (handler === 'authorize' && input?.provider_payload !== undefined) {
          const orderId = String(fake.lastOrder().id);
          const paid = fake.pay(orderId);
          sent = { ...input, provider_payload: payload(orderId, paid.id) };
        }
        const out = await original(plugin, handler, sent);
        if (handler === 'getStatus' && out?.currency === 'INR') return { ...out, currency: 'USD' };
        return out;
      };
    },
  });
  const failed = report.results.filter((item) => item.status !== 'pass');
  assert.deepEqual(failed, [], failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  assert.ok(report.results.filter((item) => item.part === 'plugin' && item.id.startsWith('case:')).length >= 7);
  assert.equal(report.ok, true);
});
