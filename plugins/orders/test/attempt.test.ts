import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { afterEach, describe, test } from 'node:test';
import { completeAttempt, startAttempt } from '../src/attempt.ts';
import { setKillAfter } from '../src/checkout.ts';
import { withRouteHost } from './support/route-host.ts';
import { type Stub, stubCtx } from './support/stub-ctx.ts';

const start = { attempt_id: 'att-1', cart_id: 'cart-1', payments: [{ provider: 'p', amount: null }] };
const browser = { attempt_id: 'att-1', source: 'browser' as const, tokens: ['tok_ok'] };

async function attemptRow(s: Stub) {
  const row = (await s.rows('checkout_attempts')).find((item) => item.attempt_id === 'att-1');
  assert.ok(row, 'the attempt row exists');
  return row;
}

async function opened(options: Parameters<typeof stubCtx>[0] = {}) {
  const s = stubCtx(options);
  await startAttempt(s.sdk, start);
  return s;
}

afterEach(() => setKillAfter(null));

describe('startAttempt', () => {
  test('stores the expected amount, holds stock, opens the session with the attempt key and keeps the client', async () => {
    const s = stubCtx();
    const attempt = await startAttempt(s.sdk, start);
    assert.equal(attempt.state, 'session_open');
    const row = await attemptRow(s);
    assert.equal(row.cart_id, 'cart-1');
    assert.equal(row.payment_provider, 'p');
    assert.equal(row.amount, '1000');
    assert.equal(row.currency, 'USD');
    assert.equal(row.session_id, 'ps_1');
    assert.deepEqual(row.client, { key_id: 'pk_test_fake' });
    const session = s.slotCalls('createSession')[0]?.input as { order_id?: string } | undefined;
    assert.equal(session?.order_id, 'att-1:0');
    assert.equal(s.stock.holds.get('att-1'), 'held');
  });

  test('a repeated start returns the stored attempt and opens no second session', async () => {
    const s = await opened();
    const again = await startAttempt(s.sdk, start);
    assert.equal(again.state, 'session_open');
    assert.equal(s.slotCalls('createSession').length, 1);
    assert.deepEqual(s.stock.reserves, ['att-1']);
  });

  test('the same attempt id for another cart is refused', async () => {
    const s = await opened();
    await assert.rejects(startAttempt(s.sdk, { ...start, cart_id: 'cart-2' }), { code: 'conflict' });
  });

  test('a provider that cannot open a session releases the hold and ends the attempt failed', async () => {
    const s = stubCtx();
    s.provider.failNext.set('createSession', 'unavailable');
    await assert.rejects(startAttempt(s.sdk, start), { code: 'unavailable' });
    assert.equal(s.stock.holds.get('att-1'), 'released');
    assert.equal((await attemptRow(s)).state, 'failed');
  });
});

describe('completeAttempt', () => {
  test('a browser complete authorizes once, places one order, and a repeat returns that order', async () => {
    const s = await opened();
    const first = await completeAttempt(s.sdk, { ...browser, provider_payload: { payment_id: 'pay_fake' } });
    assert.equal(first.state, 'placed');
    const authorize = s.slotCalls('authorize')[0]?.input as Record<string, unknown>;
    assert.equal(authorize.session_id, 'ps_1');
    assert.deepEqual(authorize.provider_payload, { payment_id: 'pay_fake' });
    const second = await completeAttempt(s.sdk, browser);
    assert.equal(second.state, 'placed');
    assert.equal(second.state === 'placed' && second.order_id, first.state === 'placed' && first.order_id);
    assert.equal(s.slotCalls('authorize').length, 1);
    assert.equal((await s.rows('orders')).length, 1);
    assert.equal(s.stock.holds.get('att-1'), 'committed');
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
  });

  test('a process that stops right after authorization leaves the provider reference on the attempt row', async () => {
    const s = await opened();
    setKillAfter('authorize');
    await assert.rejects(completeAttempt(s.sdk, browser), /killed after authorize/);
    const row = await attemptRow(s);
    assert.equal(row.state, 'authorized');
    assert.equal(row.provider_ref, 'ps_1');
    assert.equal(row.payment_status, 'authorized');
    assert.equal((await s.rows('orders')).length, 0);

    setKillAfter(null);
    const resumed = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'reconcile' });
    assert.equal(resumed.state, 'placed');
    assert.equal(s.slotCalls('authorize').length, 1, 'the resumed attempt does not pay again');
  });

  test('an oversized or malformed provider payload is refused before any provider call', async () => {
    const s = await opened();
    await assert.rejects(completeAttempt(s.sdk, { ...browser, provider_payload: { blob: 'x'.repeat(5000) } }), {
      code: 'payload_too_large',
    });
    await assert.rejects(
      completeAttempt(s.sdk, { ...browser, provider_payload: { n: 1 } as unknown as Record<string, string> }),
      { code: 'bad_input' },
    );
    assert.equal(s.slotCalls('authorize').length, 0);
  });

  test('a lost hold that can be taken again still places the order under a new hold id', async () => {
    const s = await opened();
    s.stock.expire('att-1');
    const result = await completeAttempt(s.sdk, browser);
    assert.equal(result.state, 'placed');
    assert.deepEqual(s.stock.reserves, ['att-1', 'att-1:hold']);
    assert.equal((await attemptRow(s)).hold_id, 'att-1:hold');
    assert.equal(s.stock.holds.get('att-1:hold'), 'committed');
  });

  test('a lost hold that cannot be taken again voids the payment and ends the attempt hold_expired', async () => {
    const s = await opened();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    const result = await completeAttempt(s.sdk, browser);
    assert.deepEqual(result, { state: 'failed', code: 'hold_expired', undone: true });
    const row = await attemptRow(s);
    assert.equal(row.state, 'failed');
    assert.equal(row.error_code, 'hold_expired');
    assert.equal(s.slotCalls('voidPayment').length, 1);
    assert.equal((await s.rows('orders')).length, 0);
  });

  test('the same lost hold with a provider that cannot void is captured and then refunded', async () => {
    const s = await opened();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    s.provider.voidSupported = false;
    const result = await completeAttempt(s.sdk, browser);
    assert.equal(result.state, 'failed');
    assert.equal(s.slotCalls('capture').length, 1);
    assert.equal(s.slotCalls('refund').length, 1);
  });

  test('a concurrent completion that already placed and committed the attempt does not trigger a second stock hold', async () => {
    const s = await opened();
    const plugins = s.sdk.plugins as {
      call: (input: { plugin: string; service: string; input: Record<string, unknown> }) => Promise<unknown>;
    };
    const call = plugins.call;
    let raced = false;
    plugins.call = async (request) => {
      if (request.plugin === 'inventory' && request.service === 'extend_hold' && !raced) {
        raced = true;
        await completeAttempt(s.sdk, browser);
      }
      return call(request);
    };
    const result = await completeAttempt(s.sdk, browser);
    assert.equal(result.state, 'placed');
    assert.deepEqual(s.stock.reserves, ['att-1']);
  });

  for (const voidSupported of [true, false]) {
    test(`browser and webhook racing on a lost hold undo the payment once (void supported: ${voidSupported})`, async () => {
      const s = await opened();
      s.stock.expire('att-1');
      s.stock.reserveConflict = true;
      s.provider.voidSupported = voidSupported;
      const slots = s.sdk.slots as { call: (input: { handler: string }) => Promise<unknown> };
      const call = slots.call;
      let webhook: Promise<Awaited<ReturnType<typeof completeAttempt>>> | null = null;
      slots.call = async (request) => {
        if (request.handler === 'voidPayment' && webhook === null) {
          webhook = completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
        }
        return call(request);
      };
      const result = await completeAttempt(s.sdk, browser);
      assert.deepEqual(result, { state: 'failed', code: 'hold_expired', undone: true });
      assert.equal((await attemptRow(s)).state, 'failed');
      assert.deepEqual(await webhook, { state: 'failed', code: 'hold_expired', undone: true });
      assert.equal(s.slotCalls('voidPayment').length, 1);
      assert.equal(s.slotCalls('capture').length, voidSupported ? 0 : 1);
      assert.equal(s.slotCalls('refund').length, voidSupported ? 0 : 1);
    });

    test(`browser waits when webhook claims the lost-hold undo first (void supported: ${voidSupported})`, async () => {
      const s = await opened();
      s.stock.expire('att-1');
      s.stock.reserveConflict = true;
      s.provider.voidSupported = voidSupported;
      const slots = s.sdk.slots as { call: (input: { handler: string }) => Promise<unknown> };
      const call = slots.call;
      const data = s.sdk.data as {
        insert_if_absent: (
          input: Record<string, unknown>,
        ) => Promise<{ row: Record<string, unknown>; inserted: boolean }>;
      };
      const insertIfAbsent = data.insert_if_absent;
      let releaseVoid = () => {};
      const browserObservedPending = new Promise<void>((resolve) => {
        releaseVoid = resolve;
      });
      data.insert_if_absent = async (request) => {
        const claimed = await insertIfAbsent(request);
        if (request.table === 'payments' && !claimed.inserted) releaseVoid();
        return claimed;
      };
      let webhook: Promise<Awaited<ReturnType<typeof completeAttempt>>> | null = null;
      let voidEntered = () => {};
      const webhookClaimed = new Promise<void>((resolve) => {
        voidEntered = resolve;
      });
      slots.call = async (request) => {
        if (request.handler === 'authorize') {
          const auth = await call(request);
          webhook = completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
          await webhookClaimed;
          return auth;
        }
        if (request.handler === 'voidPayment') {
          voidEntered();
          await browserObservedPending;
        }
        return call(request);
      };
      const result = await completeAttempt(s.sdk, browser);
      assert.deepEqual(result, { state: 'failed', code: 'hold_expired', undone: true });
      assert.equal(s.provider.status, voidSupported ? 'canceled' : 'refunded');
      assert.equal((await attemptRow(s)).state, 'failed');
      assert.deepEqual(await webhook, { state: 'failed', code: 'hold_expired', undone: true });
      assert.equal(s.slotCalls('voidPayment').length, 1);
      assert.equal(s.slotCalls('capture').length, voidSupported ? 0 : 1);
      assert.equal(s.slotCalls('refund').length, voidSupported ? 0 : 1);
    });
  }

  test('an authorized amount that differs from the stored amount is undone and ends amount_mismatch', async () => {
    const s = await opened();
    s.provider.beforeAuthorize = async () => {
      s.provider.amount = '999';
    };
    const result = await completeAttempt(s.sdk, browser);
    assert.deepEqual(result, { state: 'failed', code: 'amount_mismatch', undone: true });
    assert.equal((await attemptRow(s)).error_code, 'amount_mismatch');
    assert.equal(s.slotCalls('voidPayment').length, 1);
    assert.equal((await s.rows('orders')).length, 0);
    assert.equal(s.stock.holds.get('att-1'), 'released');
  });

  test('an undo that cannot finish leaves the attempt authorized, and a later reconcile run finishes it', async () => {
    const s = await opened();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    s.provider.voidSupported = false;
    s.provider.failNext.set('capture', 'unavailable');
    const first = await completeAttempt(s.sdk, browser);
    assert.deepEqual(first, { state: 'failed', code: 'hold_expired', undone: false });
    const row = await attemptRow(s);
    assert.equal(row.state, 'authorized');
    assert.equal(row.undo_reason, 'hold_expired');
    assert.equal(s.emitted.at(-1)?.name, 'payment.undo_failed');

    const later = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'reconcile' });
    assert.deepEqual(later, { state: 'failed', code: 'hold_expired', undone: true });
    assert.equal((await attemptRow(s)).state, 'failed');
    assert.equal(s.slotCalls('refund').length, 1);
  });

  test('a webhook source reads the provider status and never calls authorize', async () => {
    const s = await opened();
    s.provider.status = 'authorized';
    const result = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
    assert.equal(result.state, 'placed');
    assert.equal(s.slotCalls('authorize').length, 0);
  });

  test('a webhook source on a session that is not paid yet changes nothing', async () => {
    const s = await opened();
    const result = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
    assert.equal(result.state, 'open');
    assert.equal((await attemptRow(s)).state, 'session_open');
  });

  test('a browser call that returns after a webhook already placed the order gets that same order', async () => {
    const s = await opened();
    let webhook: Awaited<ReturnType<typeof completeAttempt>> | null = null;
    s.provider.beforeAuthorize = async () => {
      s.provider.beforeAuthorize = null;
      s.provider.status = 'authorized';
      webhook = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
    };
    const result = await completeAttempt(s.sdk, browser);
    assert.equal(result.state, 'placed');
    assert.deepEqual(webhook, result);
    assert.equal((await s.rows('orders')).length, 1);
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
  });

  test('two callers finishing the same placed attempt at once announce the order once', async () => {
    const s = await opened();
    const events = s.sdk.events as { emit: (name: string, payload?: unknown) => Promise<unknown> };
    const emit = events.emit;
    let other: Promise<unknown> | null = null;
    events.emit = async (name, payload) => {
      const sent = await emit(name, payload);
      // The second caller runs to the end between the first caller's announcement and anything it writes next.
      if (name === 'order.placed' && other === null) {
        other = completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
        await other;
      }
      return sent;
    };
    const result = await completeAttempt(s.sdk, browser);
    assert.equal(result.state, 'placed');
    assert.deepEqual(await other, result);
    assert.equal((await s.rows('orders')).length, 1);
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
    assert.equal((await attemptRow(s)).emitted, true);
  });

  test('an announcement that fails is not marked sent, so the next call announces the order', async () => {
    const s = await opened();
    const events = s.sdk.events as { emit: (name: string, payload?: unknown) => Promise<unknown> };
    const emit = events.emit;
    events.emit = async (name, payload) => {
      if (name === 'order.placed') {
        events.emit = emit;
        throw Object.assign(new Error('the outbox is not reachable'), { code: 'unavailable' });
      }
      return emit(name, payload);
    };
    await assert.rejects(completeAttempt(s.sdk, browser), { code: 'unavailable' });
    assert.equal((await attemptRow(s)).emitted, false);
    const again = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'webhook' });
    assert.equal(again.state, 'placed');
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
    assert.equal((await attemptRow(s)).emitted, true);
  });

  test('a forged callback with a code other than card_declined leaves the attempt open for the real one', async () => {
    const s = await opened();
    s.provider.authorizeAnswer = { status: 'declined', code: 'signature_mismatch', redirect_url: null };
    const forged = await completeAttempt(s.sdk, { ...browser, provider_payload: { signature: 'forged' } });
    assert.deepEqual(forged, { state: 'open', status: 'declined', code: 'signature_mismatch', redirect_url: null });
    assert.equal((await attemptRow(s)).state, 'session_open');
    assert.equal(s.stock.holds.get('att-1'), 'held');
    assert.equal(s.slotCalls('voidPayment').length, 0);

    s.provider.authorizeAnswer = null;
    const real = await completeAttempt(s.sdk, { ...browser, provider_payload: { signature: 'good' } });
    assert.equal(real.state, 'placed');
  });

  test('a card decline ends the attempt and releases the hold', async () => {
    const s = await opened();
    s.provider.authorizeAnswer = { status: 'declined', code: 'card_declined', redirect_url: null };
    const result = await completeAttempt(s.sdk, browser);
    assert.equal(result.state, 'failed');
    assert.equal(result.state === 'failed' && result.code, 'card_declined');
    assert.equal((await attemptRow(s)).state, 'failed');
    assert.equal(s.stock.holds.get('att-1'), 'released');
  });

  test('stores email_normalized, email_hash and discount columns on checkout, and empties when absent', async () => {
    const withDiscount = stubCtx();
    const originalSnapshot = withDiscount.sdk.plugins.call.bind(withDiscount.sdk.plugins);
    withDiscount.sdk.plugins.call = async (request) => {
      const answer = await originalSnapshot(request);
      if (request.plugin === 'cart' && request.service === 'snapshot') {
        return {
          ...(answer as Record<string, unknown>),
          email: '  Buyer@Example.TEST  ',
          discount_total: '150',
          discount_code: 'WELCOME',
        };
      }
      return answer;
    };
    await startAttempt(withDiscount.sdk, start);
    const placed = await completeAttempt(withDiscount.sdk, browser);
    assert.equal(placed.state, 'placed');
    const row = (await withDiscount.rows('orders'))[0];
    const expectedHash = createHash('sha256').update('buyer@example.test').digest('hex');
    assert.equal(row.email_normalized, 'buyer@example.test');
    assert.equal(row.email_hash, expectedHash);
    assert.equal(row.discount_total, '150');
    assert.equal(row.discount_code, 'WELCOME');

    const empty = stubCtx();
    const originalEmpty = empty.sdk.plugins.call.bind(empty.sdk.plugins);
    empty.sdk.plugins.call = async (request) => {
      const answer = await originalEmpty(request);
      if (request.plugin === 'cart' && request.service === 'snapshot') {
        return { ...(answer as Record<string, unknown>), email: null };
      }
      return answer;
    };
    await startAttempt(empty.sdk, start);
    const placedEmpty = await completeAttempt(empty.sdk, browser);
    assert.equal(placedEmpty.state, 'placed');
    const emptyRow = (await empty.rows('orders'))[0];
    assert.equal(emptyRow.email_normalized, '');
    assert.equal(emptyRow.email_hash, '');
    assert.equal(emptyRow.discount_total, null);
    assert.equal(emptyRow.discount_code, null);
  });
});

describe('start and complete routes', () => {
  test('start opens a session, complete places the order, and a repeated complete returns it', async () => {
    await withRouteHost(async ({ host, cartId, call }) => {
      const started = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        { cart_id: cartId, payment: { provider: 'payment-manual' } },
        { 'idempotency-key': 'route-attempt-1' },
      );
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const startBody = started.body as Record<string, unknown>;
      assert.deepEqual(Object.keys(startBody).sort(), ['amount', 'attempt_id', 'client', 'currency', 'state']);
      assert.equal(startBody.attempt_id, 'route-attempt-1');
      assert.equal(startBody.state, 'session_open');
      assert.equal(startBody.amount, '1700');

      const twoTenders = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        { cart_id: cartId, payments: [{ provider: 'payment-manual' }] },
        { 'idempotency-key': 'route-attempt-2' },
      );
      assert.equal((twoTenders.body as { error?: { code?: string } }).error?.code, 'bad_input');

      const complete = () =>
        call(
          'orders',
          'POST',
          '/store/checkout/complete',
          { attempt_id: 'route-attempt-1', payment: { token: 'tok_ok' } },
          { 'idempotency-key': 'route-complete-1' },
        );
      const placed = await complete();
      assert.equal(placed.status, 201, JSON.stringify(placed.body));
      const order = placed.body as Record<string, unknown>;
      assert.equal(order.state, 'open');
      assert.equal(order.total, '1700');
      assert.equal(order.lines, undefined);
      const again = await complete();
      assert.equal((again.body as { id: string }).id, order.id);
      assert.equal(host.emitted().filter((event) => event.name === 'order.placed').length, 1);
    });
  });
});
