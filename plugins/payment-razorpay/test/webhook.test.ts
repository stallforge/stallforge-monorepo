import assert from 'node:assert/strict';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import shapes from './fixtures/razorpay-shapes.json' with { type: 'json' };
import { checkoutSignature, createFakeRazorpay, FAKE, sign } from './support/fake-razorpay.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN = 'payment-razorpay';

async function open(t: TestContext) {
  const fake = createFakeRazorpay();
  const host: any = await createTestkitAdapter().create({ network: { fetchImpl: fake.fetchImpl } });
  t.after(() => host.close());
  const loaded = await host.load(dir);
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  host.setSetting(PLUGIN, 'key_id', FAKE.keyId);
  host.setSecret(PLUGIN, 'key_secret', FAKE.keySecret);
  host.setSecret(PLUGIN, 'api_basic', FAKE.apiBasic);
  host.setSecret(PLUGIN, 'webhook_secret', FAKE.webhookSecret);
  const call = (handler: string, input: Record<string, unknown>): Promise<any> =>
    host.callHandler(PLUGIN, handler, input);
  const session = await call('createSession', {
    order_id: 'attempt-webhook-0001:0',
    amount: '29900',
    currency: 'INR',
    capture_method: 'automatic',
    test_mode: true,
  });
  const orderId: string = session.client.order_id;
  const statusEvents = () =>
    host
      .emitted()
      .filter((item: any) => item.name === 'payment.status_changed')
      .map((item: any) => item.payload);
  const status = async () => (await call('getStatus', { session_id: session.session_id })).status;
  return { fake, host, call, session, orderId, statusEvents, status };
}

type Shape = keyof typeof shapes;

// A webhook body from the documented shapes, pointed at the given Razorpay order.
function eventBody(
  name: Shape,
  orderId: string,
  paymentId = 'pay_fakeWebhook0001',
  extra: Record<string, unknown> = {},
) {
  const event = structuredClone(shapes[name]) as any;
  event.payload.payment.entity = { ...event.payload.payment.entity, order_id: orderId, id: paymentId, ...extra };
  if (event.payload.order) event.payload.order.entity.id = orderId;
  return JSON.stringify(event);
}

let counter = 0;
function deliver(host: any, body: string, headers: Record<string, string> = {}) {
  counter += 1;
  return host.deliverWebhook(PLUGIN, 'razorpay', {
    headers: {
      'X-Razorpay-Signature': sign(FAKE.webhookSecret, body),
      'X-Razorpay-Event-Id': `evt_fake${String(counter).padStart(8, '0')}`,
      ...headers,
    },
    body,
  });
}

test('a missing or wrong signature answers 400 and changes nothing; the body is read only after the check', async (t) => {
  const ctx = await open(t);
  const body = eventBody('webhook_payment_captured', ctx.orderId);
  const before = ctx.statusEvents().length;
  const missing = await ctx.host.deliverWebhook(PLUGIN, 'razorpay', {
    headers: { 'X-Razorpay-Event-Id': 'evt_1' },
    body,
  });
  assert.equal(missing.status, 400);
  assert.equal((await deliver(ctx.host, body, { 'X-Razorpay-Signature': 'ab'.repeat(32) })).status, 400);
  assert.equal(
    (await deliver(ctx.host, body, { 'X-Razorpay-Signature': sign('another-secret', body) })).status,
    400,
    'a signature with another secret is refused',
  );
  const reserialized = JSON.stringify(JSON.parse(body), null, 2);
  assert.equal(
    (await deliver(ctx.host, reserialized, { 'X-Razorpay-Signature': sign(FAKE.webhookSecret, body) })).status,
    400,
    'the signature covers the exact bytes, not the parsed event',
  );
  const notJson = 'not json at all';
  assert.deepEqual(
    JSON.parse((await deliver(ctx.host, notJson, { 'X-Razorpay-Signature': 'ab'.repeat(32) })).body_text),
    {
      error: 'bad_signature',
    },
  );
  assert.deepEqual(JSON.parse((await deliver(ctx.host, notJson)).body_text), { error: 'bad_json' });
  assert.equal(await ctx.status(), 'created');
  assert.equal(ctx.statusEvents().length, before);
});

test('a missing event id answers 400; a repeated event id answers 200 and changes nothing', async (t) => {
  const ctx = await open(t);
  const body = eventBody('webhook_payment_captured', ctx.orderId);
  const noId = await ctx.host.deliverWebhook(PLUGIN, 'razorpay', {
    headers: { 'X-Razorpay-Signature': sign(FAKE.webhookSecret, body) },
    body,
  });
  assert.equal(noId.status, 400);
  const first = await deliver(ctx.host, body, { 'X-Razorpay-Event-Id': 'evt_fakeDuplicate01' });
  assert.equal(first.status, 200);
  assert.deepEqual(JSON.parse(first.body_text), { duplicate: false, changed: true });
  const again = await deliver(ctx.host, body, { 'X-Razorpay-Event-Id': 'evt_fakeDuplicate01' });
  assert.equal(again.status, 200);
  assert.deepEqual(JSON.parse(again.body_text), { duplicate: true });
  assert.equal(ctx.statusEvents().filter((item: any) => item.status === 'captured').length, 1);
});

test('each Razorpay event moves the session forward and announces only a real change', async (t) => {
  const ctx = await open(t);
  const sessionId = ctx.session.session_id;
  const created = ctx.statusEvents().length;

  assert.equal((await deliver(ctx.host, eventBody('webhook_payment_pending', ctx.orderId))).status, 200);
  assert.equal(await ctx.status(), 'pending');
  assert.equal((await deliver(ctx.host, eventBody('webhook_payment_failed', ctx.orderId))).status, 200);
  assert.equal(await ctx.status(), 'pending', 'declined ranks with pending, so it is not a forward move');
  assert.equal((await deliver(ctx.host, eventBody('webhook_payment_authorized', ctx.orderId))).status, 200);
  const authorized = await ctx.call('getStatus', { session_id: sessionId });
  assert.deepEqual(authorized, {
    session_id: sessionId,
    order_id: 'attempt-webhook-0001:0',
    status: 'authorized',
    amount: '29900',
    currency: 'INR',
    captured: '0',
  });
  assert.equal((await deliver(ctx.host, eventBody('webhook_order_paid', ctx.orderId))).status, 200);
  assert.equal((await ctx.call('getStatus', { session_id: sessionId })).captured, '29900');
  assert.equal(await ctx.status(), 'captured');
  assert.deepEqual(
    JSON.parse((await deliver(ctx.host, eventBody('webhook_payment_captured', ctx.orderId))).body_text),
    { duplicate: false, changed: false },
    'the same status again is not a change',
  );
  assert.deepEqual(
    ctx.statusEvents().slice(created),
    ['pending', 'authorized', 'captured'].map((status) => ({ session_id: sessionId, status })),
  );
});

test('a failed payment declines a session that had no payment yet', async (t) => {
  const ctx = await open(t);
  assert.equal((await deliver(ctx.host, eventBody('webhook_payment_failed', ctx.orderId))).status, 200);
  assert.equal(await ctx.status(), 'declined');
  assert.equal((await deliver(ctx.host, eventBody('webhook_payment_captured', ctx.orderId))).status, 200);
  assert.equal(await ctx.status(), 'captured', 'a later successful payment on the same order still applies');
});

test('an event that would move the session backwards is ignored, because Razorpay does not order deliveries', async (t) => {
  const ctx = await open(t);
  await deliver(ctx.host, eventBody('webhook_payment_captured', ctx.orderId));
  const events = ctx.statusEvents().length;
  const late = await deliver(ctx.host, eventBody('webhook_payment_authorized', ctx.orderId));
  assert.deepEqual(JSON.parse(late.body_text), { duplicate: false, changed: false });
  assert.equal(await ctx.status(), 'captured');
  assert.equal(ctx.statusEvents().length, events);
});

test('an event for an unknown order or of an unmapped type answers 200 and is ignored', async (t) => {
  const ctx = await open(t);
  const unknown = await deliver(ctx.host, eventBody('webhook_payment_captured', 'order_fakeUnknown0001'));
  assert.equal(unknown.status, 200);
  assert.deepEqual(JSON.parse(unknown.body_text), { ignored: true });
  const other = JSON.stringify({ entity: 'event', event: 'refund.created', payload: {} });
  assert.deepEqual(JSON.parse((await deliver(ctx.host, other)).body_text), { ignored: true });
  assert.equal(await ctx.status(), 'created');
});

test('the webhook makes no Razorpay call, so it answers well inside the time Razorpay allows', async (t) => {
  const ctx = await open(t);
  const before = ctx.fake.sent.length;
  for (const name of ['webhook_payment_authorized', 'webhook_payment_captured', 'webhook_order_paid'] as const) {
    await deliver(ctx.host, eventBody(name, ctx.orderId));
  }
  assert.equal(ctx.fake.sent.length, before);
});

test('after a signed webhook captured the payment, the browser callback answers the stored result', async (t) => {
  const ctx = await open(t);
  await deliver(ctx.host, eventBody('webhook_payment_captured', ctx.orderId, 'pay_fakeWebhook0002'));
  const before = ctx.fake.sent.length;
  const answer = await ctx.call('authorize', {
    session_id: ctx.session.session_id,
    provider_payload: {
      razorpay_payment_id: 'pay_fakeWebhook0002',
      razorpay_order_id: ctx.orderId,
      razorpay_signature: checkoutSignature(ctx.orderId, 'pay_fakeWebhook0002'),
    },
  });
  assert.deepEqual(answer, { status: 'captured', code: null, redirect_url: null });
  assert.equal(ctx.fake.sent.length, before);
});
