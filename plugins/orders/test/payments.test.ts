import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  captureAfterPlacement,
  captureOnFulfillment,
  captureOrder,
  derivePaymentState,
  extendPendingHold,
  paymentEvent,
  placementPlan,
  refundOrder,
  sessionInput,
  totalsOf,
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
    test(name, () => assert.equal(derivePaymentState(totalsOf([...rows])), state));
  }

  test('totals are exact for amounts beyond the safe integer range', () => {
    const t = totalsOf([row('authorization', '9007199254740993'), row('capture', '9007199254740993')]);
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
    assert.equal(totalsOf(await ledger(h, order.id)).captured, 1000n);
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
      ['r1:0', 'r3:0'],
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

async function pendingOrder(h: ReturnType<typeof memorySdk>) {
  const order = await h.seed('orders', {
    state: 'pending',
    payment_state: 'not_paid',
    fulfillment_state: 'unfulfilled',
    return_state: 'none',
    attempt_id: 'att_p',
    total: '1000',
    currency: 'USD',
  });
  await h.sdk.data.insert(initialChange(order.id, 'placed', '2030-01-01T00:00:00.000Z', 'system'));
  await h.seed('payments', {
    order_id: order.id,
    provider: 'prov',
    kind: 'authorization',
    amount: '1000',
    status: 'pending',
    provider_ref: 'ps_9',
    op_key: 'auth:att_p',
  });
  return order;
}

function inventoryService() {
  const seen: { service: string; input: Record<string, unknown> }[] = [];
  const record = (service: string) => (input: Record<string, unknown>) => {
    seen.push({ service, input });
    return { ok: true };
  };
  return {
    seen,
    services: {
      inventory: {
        extend_hold: record('extend_hold'),
        release: record('release'),
        commit: record('commit'),
      },
    },
  };
}

const pendingSetup = (settings: Record<string, string> = {}) => {
  const inv = inventoryService();
  const p = provider();
  const h = memorySdk({
    plugin: 'orders',
    manifests: [manifest],
    settings,
    slots: { prov: p.handlers },
    services: inv.services,
  });
  return { h, inv, p };
};

const snapshot = async (h: ReturnType<typeof memorySdk>, orderId: string) => ({
  order: await h.sdk.data.get({ table: 'orders', id: orderId }),
  payments: (await h.sdk.data.list({ table: 'payments', where: { order_id: orderId } })).items.map((r) => [
    r.id,
    r.version,
    r.status,
  ]),
  changes: h.count('order_changes'),
  transitions: h.count('order_transitions'),
});

describe('pending placement', () => {
  test('a pending authorization plans an unpaid pending order with an extended hold', () => {
    const plan = placementPlan('pending');
    assert.deepEqual(plan.states, {
      state: 'pending',
      payment_state: 'not_paid',
      fulfillment_state: 'unfulfilled',
      return_state: 'none',
    });
    assert.equal(plan.authorizationStatus, 'pending');
    assert.equal(plan.extendHold, true);
  });

  test('authorized and captured answers plan an open order with no extended hold', () => {
    assert.equal(placementPlan('authorized').states.state, 'open');
    assert.equal(placementPlan('captured').states.payment_state, 'captured');
    assert.equal(placementPlan('authorized').extendHold, false);
  });

  test('any other answer does not place an order', () => {
    for (const status of ['declined', 'requires_action', 'created']) {
      assert.throws(() => placementPlan(status), { code: 'conflict' });
    }
  });

  test('checkout extends the hold with kind pending for the attempt', async () => {
    const { h, inv } = pendingSetup();
    await extendPendingHold(h.sdk, 'att_p');
    assert.deepEqual(inv.seen, [{ service: 'extend_hold', input: { attempt_id: 'att_p', kind: 'pending' } }]);
  });

  test('a pending order is never captured after placement', async () => {
    const { h, p } = pendingSetup({ capture_mode: 'automatic' });
    const order = await pendingOrder(h);
    const result = await captureAfterPlacement(h.sdk, { orderId: order.id, attemptId: 'att_p' });
    assert.equal(result?.captured, false);
    assert.equal(p.log.filter((c) => c.handler === 'capture').length, 0);
  });
});

describe('payment_event', () => {
  test('authorized opens a pending order and commits the hold', async () => {
    const { h, inv } = pendingSetup();
    const order = await pendingOrder(h);
    const beforeEvents = h.emitted.length;
    const result = await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status: 'authorized' });
    assert.equal(result.applied, true);
    const fresh = await h.sdk.data.get({ table: 'orders', id: order.id });
    assert.deepEqual([fresh.state, fresh.payment_state], ['open', 'authorized']);
    const [auth] = (await h.sdk.data.list({ table: 'payments', where: { order_id: order.id } })).items;
    assert.equal(auth.status, 'succeeded');
    assert.deepEqual(inv.seen, [{ service: 'commit', input: { attempt_id: 'att_p' } }]);
    assert.equal(h.count('order_transitions'), 2);
    assert.equal(
      h.emitted.slice(beforeEvents).some((e) => e.name === 'order.placed' || e.name === 'order.opened'),
      false,
    );
  });

  test('captured opens it with payment captured and a capture row', async () => {
    const { h } = pendingSetup();
    const order = await pendingOrder(h);
    await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status: 'captured' });
    const fresh = await h.sdk.data.get({ table: 'orders', id: order.id });
    assert.deepEqual([fresh.state, fresh.payment_state], ['open', 'captured']);
    const rows = (await h.sdk.data.list({ table: 'payments', where: { order_id: order.id } })).items;
    assert.deepEqual(rows.map((r) => [r.kind, r.status]).sort(), [
      ['authorization', 'succeeded'],
      ['capture', 'succeeded'],
    ]);
    assert.equal(totalsOf(rows).captured, 1000n);
  });

  test('failed cancels the order and releases the hold', async () => {
    const { h, inv } = pendingSetup();
    const order = await pendingOrder(h);
    await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status: 'failed' });
    const fresh = await h.sdk.data.get({ table: 'orders', id: order.id });
    assert.deepEqual([fresh.state, fresh.payment_state], ['canceled', 'failed']);
    const [auth] = (await h.sdk.data.list({ table: 'payments', where: { order_id: order.id } })).items;
    assert.equal(auth.status, 'failed');
    assert.deepEqual(inv.seen, [{ service: 'release', input: { attempt_id: 'att_p' } }]);
  });

  for (const status of ['authorized', 'captured', 'failed'] as const) {
    test(`a repeated ${status} event changes nothing`, async () => {
      const { h } = pendingSetup();
      const order = await pendingOrder(h);
      await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status });
      const before = await snapshot(h, order.id);
      const again = await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status });
      assert.equal(again.applied, false);
      assert.deepEqual(await snapshot(h, order.id), before);
    });
  }

  test('two identical events at once apply once', async () => {
    const { h } = pendingSetup();
    const order = await pendingOrder(h);
    const event = { provider: 'prov', provider_ref: 'ps_9', status: 'authorized' };
    const results = await Promise.all([paymentEvent(h.sdk, event), paymentEvent(h.sdk, event)]);
    assert.deepEqual(results.map((r) => r.applied).sort(), [false, true]);
    assert.equal(h.count('order_changes'), 2);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).state, 'open');
  });

  test('a failed event on an order that is not pending changes nothing', async () => {
    const { h } = pendingSetup();
    const order = await pendingOrder(h);
    await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status: 'authorized' });
    const before = await snapshot(h, order.id);
    const result = await paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status: 'failed' });
    assert.equal(result.applied, false);
    assert.deepEqual(await snapshot(h, order.id), before);
  });

  test('an unknown reference is not_found and a bad status is bad_input', async () => {
    const { h } = pendingSetup();
    await pendingOrder(h);
    await rejectsCode(
      paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'nope', status: 'authorized' }),
      'not_found',
    );
    await rejectsCode(paymentEvent(h.sdk, { provider: 'prov', provider_ref: 'ps_9', status: 'paid' }), 'bad_input');
    await rejectsCode(paymentEvent(h.sdk, { provider: 'prov', status: 'authorized' }), 'bad_input');
  });
});

describe('several tenders', () => {
  async function twoTenderOrder() {
    const a = provider();
    const b = provider();
    const h = memorySdk({
      plugin: 'orders',
      manifests: [manifest],
      settings: { capture_mode: 'manual' },
      slots: { alpha: a.handlers, beta: b.handlers },
    });
    const order = await h.seed('orders', {
      state: 'open',
      payment_state: 'authorized',
      fulfillment_state: 'unfulfilled',
      return_state: 'none',
      attempt_id: 'att_2',
      total: '1500',
      currency: 'USD',
    });
    await h.sdk.data.insert(initialChange(order.id, 'placed', '2030-01-01T00:00:00.000Z', 'system'));
    for (const [tender, name, amount] of [
      [0, 'alpha', '1000'],
      [1, 'beta', '500'],
    ] as const) {
      await h.seed('payments', {
        order_id: order.id,
        tender,
        provider: name,
        kind: 'authorization',
        amount,
        status: 'succeeded',
        provider_ref: `ps_${name}`,
        op_key: `auth:att_2:${tender}`,
      });
    }
    return { h, a, b, order };
  }

  // Slot calls in the order they were made, across both providers.
  const refundCalls = (h: ReturnType<typeof memorySdk>) =>
    h.calls
      .filter((c) => c.kind === 'slot' && c.name === 'refund')
      .map((c) => {
        const input = c.input as Record<string, unknown>;
        return [c.target, input.amount, input.refund_key];
      });

  test('capture with no amount captures each tender for its own amount', async () => {
    const { h, a, b, order } = await twoTenderOrder();
    const result = await captureOrder(h.sdk, { orderId: order.id, opKey: 'cap' });
    assert.equal(result.amount, '1500');
    assert.deepEqual(
      [...a.log, ...b.log].filter((c) => c.handler === 'capture').map((c) => [c.input.session_id, c.input.amount]),
      [
        ['ps_alpha', '1000'],
        ['ps_beta', '500'],
      ],
    );
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'captured');
  });

  test('a refund spread over two tenders makes two provider calls with distinct keys and one row each', async () => {
    const { h, order } = await twoTenderOrder();
    await captureOrder(h.sdk, { orderId: order.id, opKey: 'cap' });
    const result = await refundOrder(h.sdk, { orderId: order.id, amount: '700', refundKey: 'r1', actor: 'a' });
    assert.equal(result.refunded, '700');
    assert.deepEqual(refundCalls(h), [
      ['beta', '500', 'r1:1'],
      ['alpha', '200', 'r1:0'],
    ]);
    const refunds = (await ledger(h, order.id)).filter((r) => r.kind === 'refund');
    assert.deepEqual(refunds.map((r) => [r.tender, r.amount, r.status]).sort(), [
      [0, '200', 'succeeded'],
      [1, '500', 'succeeded'],
    ]);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).payment_state, 'partially_refunded');

    const again = await refundOrder(h.sdk, { orderId: order.id, amount: '700', refundKey: 'r1', actor: 'a' });
    assert.equal(again.replayed, true);
    assert.equal(refundCalls(h).length, 2);
  });

  test('an over-refund across tenders is bad_input and calls no provider', async () => {
    const { h, order } = await twoTenderOrder();
    await captureOrder(h.sdk, { orderId: order.id, opKey: 'cap' });
    await rejectsCode(
      refundOrder(h.sdk, { orderId: order.id, amount: '1501', refundKey: 'r1', actor: 'a' }),
      'bad_input',
    );
    assert.deepEqual(refundCalls(h), []);
  });

  test('a refund for one tender stays on that tender', async () => {
    const { h, order } = await twoTenderOrder();
    await captureOrder(h.sdk, { orderId: order.id, opKey: 'cap' });
    await rejectsCode(
      refundOrder(h.sdk, { orderId: order.id, amount: '501', refundKey: 'r0', tender: 1, actor: 'a' }),
      'bad_input',
    );
    await refundOrder(h.sdk, { orderId: order.id, amount: '400', refundKey: 'r1', tender: 0, actor: 'a' });
    assert.deepEqual(refundCalls(h), [['alpha', '400', 'r1:0']]);
  });

  test('a failure on the second share keeps the first, fails the rest and refuses the key again', async () => {
    const { h, a, order } = await twoTenderOrder();
    await captureOrder(h.sdk, { orderId: order.id, opKey: 'cap' });
    a.handlers.refund = () => {
      throw Object.assign(new Error('no'), { code: 'refund_rejected' });
    };
    await rejectsCode(
      refundOrder(h.sdk, { orderId: order.id, amount: '700', refundKey: 'r1', actor: 'a' }),
      'refund_rejected',
    );
    const refunds = (await ledger(h, order.id)).filter((r) => r.kind === 'refund');
    assert.deepEqual(refunds.map((r) => [r.tender, r.status]).sort(), [
      [0, 'failed'],
      [1, 'succeeded'],
    ]);
    await rejectsCode(
      refundOrder(h.sdk, { orderId: order.id, amount: '700', refundKey: 'r1', actor: 'a' }),
      'conflict',
    );
  });
});
