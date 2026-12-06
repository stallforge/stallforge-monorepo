import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { completeAttempt, startAttempt } from '../src/attempt.ts';
import { onProviderEvent } from '../src/provider-events.ts';
import { withRouteHost } from './support/route-host.ts';
import { type Stub, stubCtx } from './support/stub-ctx.ts';

const start = { attempt_id: 'att-1', cart_id: 'cart-1', payments: [{ provider: 'p', amount: null }] };

async function opened(): Promise<Stub> {
  const s = stubCtx();
  await startAttempt(s.sdk, start);
  return s;
}

async function attemptRow(s: Stub) {
  const row = (await s.rows('checkout_attempts')).find((item) => item.attempt_id === 'att-1');
  assert.ok(row, 'the attempt row exists');
  return row;
}

/** The provider plugin verified its webhook and stored the new status before announcing it. */
function providerStored(s: Stub, status: string): void {
  s.provider.status = status;
}

describe('provider payment events', () => {
  test('an authorized event finishes an open attempt without calling authorize', async () => {
    const s = await opened();
    providerStored(s, 'authorized');
    const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    assert.equal(result.outcome, 'placed');
    assert.equal((await attemptRow(s)).state, 'placed');
    assert.equal(s.slotCalls('authorize').length, 0);
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
  });

  test('the same event delivered twice at once is applied by one delivery only', async () => {
    const s = await opened();
    providerStored(s, 'authorized');
    const event = { session_id: 'ps_1', status: 'authorized' };
    const outcomes = await Promise.all([onProviderEvent(s.sdk, event), onProviderEvent(s.sdk, event)]);
    assert.deepEqual(outcomes.map((item) => item.outcome).sort(), ['duplicate', 'placed']);
    assert.deepEqual([...s.claimed], ['p:ps_1:authorized']);
    assert.equal((await s.rows('orders')).length, 1);
    assert.equal(s.emitted.filter((item) => item.name === 'order.placed').length, 1);
  });

  test('a repeat after the order is placed changes nothing and calls no provider', async () => {
    const s = await opened();
    providerStored(s, 'authorized');
    await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    const slotCalls = s.calls.filter((call) => call.kind === 'slot').length;
    const again = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    assert.equal(again.outcome, 'ignored');
    assert.equal(s.calls.filter((call) => call.kind === 'slot').length, slotCalls);
  });

  test('an event the stored provider status does not back places nothing and takes no claim', async () => {
    const s = await opened();
    const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    assert.equal(result.outcome, 'not_backed');
    assert.equal(s.claimed.size, 0);
    assert.equal((await attemptRow(s)).state, 'session_open');
    assert.equal((await s.rows('orders')).length, 0);

    providerStored(s, 'authorized');
    const real = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    assert.equal(real.outcome, 'placed');
  });

  test('a declined event never ends an open attempt by itself', async () => {
    const s = await opened();
    providerStored(s, 'declined');
    const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'declined' });
    assert.equal(result.outcome, 'ignored');
    assert.equal((await attemptRow(s)).state, 'session_open');
    assert.equal(s.stock.holds.get('att-1'), 'held');
    assert.equal(s.slotCalls('voidPayment').length, 0);
  });

  test('created, pending and other in-between statuses are not claimed', async () => {
    const s = await opened();
    for (const status of ['created', 'requires_action', 'pending', 'refunded']) {
      const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status });
      assert.equal(result.outcome, 'ignored');
    }
    assert.equal(s.claimed.size, 0);
  });

  test('an event for a session no attempt knows is audited when it holds funds', async () => {
    const s = await opened();
    const unknown = await onProviderEvent(s.sdk, { session_id: 'ps_other', status: 'captured' });
    assert.equal(unknown.outcome, 'unknown_session');
    assert.deepEqual(
      s.audit.map((entry) => entry.action),
      ['orders.provider_event_unknown_session'],
    );
    const quiet = await onProviderEvent(s.sdk, { session_id: 'ps_other', status: 'declined' });
    assert.equal(quiet.outcome, 'unknown_session');
    assert.equal(s.audit.length, 1);
  });

  test('a malformed payload is refused before anything is read', async () => {
    const s = await opened();
    await assert.rejects(onProviderEvent(s.sdk, { session_id: '', status: 'authorized' }), { code: 'bad_input' });
    await assert.rejects(onProviderEvent(s.sdk, { session_id: 'ps_1', status: 7 }), { code: 'bad_input' });
    assert.equal(s.claimed.size, 0);
  });

  test('an authorized event opens an order the browser placed as pending', async () => {
    const s = await opened();
    s.provider.authorizeAnswer = { status: 'pending', code: null, redirect_url: null };
    s.provider.beforeAuthorize = async () => {
      s.provider.status = 'pending';
    };
    const placed = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'browser', tokens: ['tok_ok'] });
    assert.equal(placed.state, 'placed');
    const [pending] = await s.rows('orders');
    assert.equal(pending?.state, 'pending');

    providerStored(s, 'authorized');
    const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    assert.equal(result.outcome, 'applied');
    const [resolved] = await s.rows('orders');
    assert.equal(resolved?.state, 'open');
    assert.equal(resolved?.payment_state, 'authorized');
    assert.equal(s.stock.holds.get('att-1'), 'committed');
  });

  test('a declined event the provider does not back leaves a pending order pending', async () => {
    const s = await opened();
    s.provider.authorizeAnswer = { status: 'pending', code: null, redirect_url: null };
    s.provider.beforeAuthorize = async () => {
      s.provider.status = 'pending';
    };
    await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'browser', tokens: ['tok_ok'] });
    const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'declined' });
    assert.equal(result.outcome, 'not_backed');
    const [order] = await s.rows('orders');
    assert.equal(order?.state, 'pending');
    assert.equal(s.stock.holds.get('att-1'), 'held');
  });

  test('an event for an attempt already placed by the browser changes nothing', async () => {
    const s = await opened();
    const placed = await completeAttempt(s.sdk, { attempt_id: 'att-1', source: 'browser', tokens: ['tok_ok'] });
    assert.equal(placed.state, 'placed');
    const result = await onProviderEvent(s.sdk, { session_id: 'ps_1', status: 'authorized' });
    assert.equal(result.outcome, 'ignored');
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
  });
});

describe('provider events through the host', () => {
  test('the manual provider announcing an authorization places the order before the browser returns', async () => {
    await withRouteHost(async ({ host, cartId, call }) => {
      const started = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        { cart_id: cartId, payment: { provider: 'payment-manual' } },
        { 'idempotency-key': 'event-attempt-1' },
      );
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const created = host
        .emitted()
        .filter((event) => event.name === 'payment.status_changed' && event.source === 'payment-manual')
        .map((event) => event.payload as { session_id: string; status: string })
        .find((payload) => payload.status === 'created');
      assert.ok(created?.session_id);

      // The provider authorizes on its own (as after a signed webhook); its event reaches orders.
      await host.callHandler('payment-manual', 'authorize', { session_id: created.session_id, token: 'tok_ok' });
      assert.equal(host.emitted().filter((event) => event.name === 'order.placed').length, 1);

      const completed = await call(
        'orders',
        'POST',
        '/store/checkout/complete',
        { attempt_id: 'event-attempt-1', payment: { token: 'tok_ok' } },
        { 'idempotency-key': 'event-complete-1' },
      );
      assert.equal(completed.status, 201, JSON.stringify(completed.body));
      assert.equal((completed.body as { state: string }).state, 'open');
      assert.equal(host.emitted().filter((event) => event.name === 'order.placed').length, 1);
    });
  });
});
