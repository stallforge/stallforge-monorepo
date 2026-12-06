import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  captureAfterPlacement,
  captureOnFulfillment,
  captureOrder,
  derivePaymentState,
  refundOrder,
  sessionInput,
  summarize,
} from '../src/payments.ts';
import { initialChange, transitionOrder } from '../src/transitions.ts';
import { memorySdk } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const rejectsCode = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: { code?: string }) => error.code === code);

function provider(options: { failCapture?: boolean } = {}) {
  const log: { handler: string; input: Record<string, unknown> }[] = [];
  const captured = new Map<string, bigint>();
  const refunds = new Map<string, string>();
  const note = (handler: string, input: Record<string, unknown>) => log.push({ handler, input });
  return {
    log,
    handlers: {
      createSession(input: Record<string, unknown>) {
        note('createSession', input);
        if (typeof input.test_mode !== 'boolean') {
          throw Object.assign(new Error('test_mode is required'), { code: 'bad_input' });
        }
        return { session_id: 'ps_1', status: 'created' };
      },
      capture(input: Record<string, unknown>) {
        note('capture', input);
        if (options.failCapture) throw Object.assign(new Error('provider down'), { code: 'unavailable' });
        const now = (captured.get(String(input.session_id)) ?? 0n) + BigInt(String(input.amount));
        captured.set(String(input.session_id), now);
        return { status: 'captured', captured: String(now) };
      },
      refund(input: Record<string, unknown>) {
        note('refund', input);
        const key = String(input.refund_key);
        if (refunds.has(key)) return { status: 'refunded', refunded: refunds.get(key) };
        refunds.set(key, String(input.amount));
        return { status: 'refunded', refunded: String(input.amount) };
      },
    },
  };
}

async function authorizedOrder(h: ReturnType<typeof memorySdk>, amount = '1000') {
  const order = await h.seed('orders', {
    state: 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    return_state: 'none',
    attempt_id: 'att_1',
    total: amount,
    currency: 'USD',
  });
  await h.sdk.data.insert(initialChange(order.id, 'placed', '2030-01-01T00:00:00.000Z', 'system'));
  await h.seed('payments', {
    order_id: order.id,
    provider: 'prov',
    kind: 'authorization',
    amount,
    status: 'succeeded',
    provider_ref: 'ps_1',
    op_key: 'auth:att_1',
  });
  return order;
}

const setup = (settings: Record<string, string> = {}, p = provider()) => ({
  p,
  h: memorySdk({ plugin: 'orders', manifests: [manifest], settings, slots: { prov: p.handlers } }),
});

const ledger = async (h: ReturnType<typeof memorySdk>, orderId: string) =>
  (await h.sdk.data.list({ table: 'payments', where: { order_id: orderId } })).items;

describe('ledger arithmetic', () => {
  const row = (kind: string, amount: string, status = 'succeeded') => ({ kind, amount, status });
  for (const [name, rows, state] of [
    ['empty', [], 'not_paid'],
    ['authorized', [row('authorization', '1000')], 'authorized'],
    ['partly captured', [row('authorization', '1000'), row('capture', '400')], 'partially_captured'],
    ['captured', [row('authorization', '1000'), row('capture', '1000')], 'captured'],
    [
      'partly refunded',
      [row('authorization', '1000'), row('capture', '1000'), row('refund', '300')],
      'partially_refunded',
    ],
    ['refunded', [row('authorization', '1000'), row('capture', '1000'), row('refund', '1000')], 'refunded'],
    ['failed capture does not count', [row('authorization', '1000'), row('capture', '1000', 'failed')], 'authorized'],
    ['pending capture does not count', [row('authorization', '1000'), row('capture', '1000', 'pending')], 'authorized'],
    ['voided', [row('authorization', '1000'), row('void', '1000')], 'voided'],
  ] as const) {
    test(name, () => assert.equal(derivePaymentState(summarize([...rows])), state));
  }

  test('totals are exact for amounts beyond the safe integer range', () => {
    const t = summarize([row('authorization', '9007199254740993'), row('capture', '9007199254740993')]);
    assert.equal(t.captured, 9007199254740993n);
  });
});

describe('session input', () => {
  test('test_mode follows the store mode and the capture method follows the capture mode', () => {
    const base = { orderId: 'o1', amount: '500', currency: 'USD' };
    assert.deepEqual(sessionInput({ ...base, mode: 'test', captureMode: 'automatic' }), {
      order_id: 'o1',
      amount: '500',
      currency: 'USD',
      capture_method: 'automatic',
      test_mode: true,
    });
    const live = sessionInput({ ...base, mode: 'live', captureMode: 'manual' });
    assert.equal(live.test_mode, false);
    assert.equal(live.capture_method, 'manual');
  });
});

describe('capture modes', () => {
  test('automatic: captures after placement and a second call is a replay', async () => {
    const { h, p } = setup({ capture_mode: 'automatic' });
    const order = await authorizedOrder(h);
    const first = await captureAfterPlacement(h.sdk, { orderId: order.id, attemptId: 'att_1' });
    assert.equal(first?.captured, true);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'captured');
    const again = await captureAfterPlacement(h.sdk, { orderId: order.id, attemptId: 'att_1' });
    assert.equal(again?.replayed, true);
    assert.equal(p.log.filter((c) => c.handler === 'capture').length, 1);
  });

  test('automatic: a provider failure keeps the order authorized and records the failure', async () => {
    const { h } = setup({ capture_mode: 'automatic' }, provider({ failCapture: true }));
    const order = await authorizedOrder(h);
    const result = await captureAfterPlacement(h.sdk, { orderId: order.id, attemptId: 'att_1' });
    assert.equal(result?.captured, false);
    const fresh = await h.sdk.data.get({ table: 'orders', id: order.id });
    assert.deepEqual([fresh.state, fresh.payment_state], ['open', 'authorized']);
    const failed = (await ledger(h, order.id)).filter((r) => r.kind === 'capture');
    assert.deepEqual(
      failed.map((r) => r.status),
      ['failed'],
    );
    assert.deepEqual(
      h.emitted.map((e) => e.name),
      ['payment.capture_failed'],
    );
  });

  test('manual: nothing is captured after placement; partial then rest', async () => {
    const { h } = setup({ capture_mode: 'manual' });
    const order = await authorizedOrder(h);
    assert.equal(await captureAfterPlacement(h.sdk, { orderId: order.id, attemptId: 'att_1' }), null);
    await captureOrder(h.sdk, { orderId: order.id, amount: '400', opKey: 'k1' });
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'partially_captured');
    await rejectsCode(captureOrder(h.sdk, { orderId: order.id, amount: '700', opKey: 'k2' }), 'bad_input');
    await captureOrder(h.sdk, { orderId: order.id, opKey: 'k3' });
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'captured');
    assert.equal(summarize(await ledger(h, order.id)).captured, 1000n);
  });

  test('on_fulfillment: captures at the first fulfilled or shipped state only', async () => {
    const { h, p } = setup({ capture_mode: 'on_fulfillment' });
    const order = await authorizedOrder(h);
    assert.equal(await captureAfterPlacement(h.sdk, { orderId: order.id, attemptId: 'att_1' }), null);
    await transitionOrder(h.sdk, {
      orderId: order.id,
      dimension: 'fulfillment',
      to: 'partially_fulfilled',
      actor: 'a',
    });
    assert.equal(
      await captureOnFulfillment(h.sdk, {
        orderId: order.id,
        dimension: 'fulfillment',
        from: 'unfulfilled',
        to: 'partially_fulfilled',
      }),
      null,
    );
    await transitionOrder(h.sdk, { orderId: order.id, dimension: 'fulfillment', to: 'fulfilled', actor: 'a' });
    const done = await captureOnFulfillment(h.sdk, {
      orderId: order.id,
      dimension: 'fulfillment',
      from: 'partially_fulfilled',
      to: 'fulfilled',
    });
    assert.equal(done?.captured, true);
    assert.equal(p.log.filter((c) => c.handler === 'capture').length, 1);
    await transitionOrder(h.sdk, { orderId: order.id, dimension: 'fulfillment', to: 'shipped', actor: 'a' });
    assert.equal(
      await captureOnFulfillment(h.sdk, {
        orderId: order.id,
        dimension: 'fulfillment',
        from: 'fulfilled',
        to: 'shipped',
      }),
      null,
    );
  });
});

describe('refunds', () => {
  async function capturedOrder() {
    const s = setup({ capture_mode: 'manual' });
    const order = await authorizedOrder(s.h);
    await captureOrder(s.h.sdk, { orderId: order.id, opKey: 'cap' });
    return { ...s, order };
  }

  test('a refund above the captured amount is bad_input and calls no provider', async () => {
    const { h, p, order } = await capturedOrder();
    await rejectsCode(
      refundOrder(h.sdk, { orderId: order.id, amount: '1001', refundKey: 'r1', actor: 'a' }),
      'bad_input',
    );
    assert.equal(p.log.filter((c) => c.handler === 'refund').length, 0);
  });

  test('partial then full refund moves the payment state and audits', async () => {
    const { h, p, order } = await capturedOrder();
    await refundOrder(h.sdk, { orderId: order.id, amount: '300', refundKey: 'r1', actor: 'a' });
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'partially_refunded');
    await rejectsCode(
      refundOrder(h.sdk, { orderId: order.id, amount: '701', refundKey: 'r2', actor: 'a' }),
      'bad_input',
    );
    await refundOrder(h.sdk, { orderId: order.id, amount: '700', refundKey: 'r3', actor: 'a' });
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'refunded');
    assert.deepEqual(
      p.log.filter((c) => c.handler === 'refund').map((c) => c.input.refund_key),
      ['r1', 'r3'],
    );
    assert.equal(h.audit.length, 2);
  });

  test('the same refund key twice is a replay', async () => {
    const { h, p, order } = await capturedOrder();
    await refundOrder(h.sdk, { orderId: order.id, amount: '300', refundKey: 'r1', actor: 'a' });
    const again = await refundOrder(h.sdk, { orderId: order.id, amount: '300', refundKey: 'r1', actor: 'a' });
    assert.equal(again.replayed, true);
    assert.equal(p.log.filter((c) => c.handler === 'refund').length, 1);
  });

  test('a provider refusal marks the row failed and rethrows the provider code', async () => {
    const s = await capturedOrder();
    s.p.handlers.refund = () => {
      throw Object.assign(new Error('no'), { code: 'refund_rejected' });
    };
    await rejectsCode(
      refundOrder(s.h.sdk, { orderId: s.order.id, amount: '100', refundKey: 'r1', actor: 'a' }),
      'refund_rejected',
    );
    const refund = (await ledger(s.h, s.order.id)).find((r) => r.kind === 'refund');
    assert.equal(refund?.status, 'failed');
  });
});

describe('applyOrderChange is the only orders writer from payments', () => {
  test('capture and refund tag every orders update', async () => {
    const { h } = setup({ capture_mode: 'manual' });
    const order = await authorizedOrder(h);
    h.orderWrites.length = 0;
    await captureOrder(h.sdk, { orderId: order.id, opKey: 'cap' });
    await refundOrder(h.sdk, { orderId: order.id, amount: '100', refundKey: 'r1', actor: 'a' });
    const updates = h.orderWrites.filter((w) => w.op === 'update' || w.op === 'batch');
    assert.ok(updates.length >= 2);
    assert.ok(updates.every((w) => w.via === 'applyOrderChange'));
  });
});
