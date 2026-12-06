// @ts-nocheck
// The provider's signed webhook finishes a checkout while the browser's complete call is still waiting on the
// provider; and the webhook signature rules, all over the real webhook route on PostgreSQL.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { skipPg } from '../setup/commerce.mjs';
import { waitFor } from '../support/wait.mjs';
import {
  attemptRow,
  bootRaces,
  callCount,
  completeCheckout,
  control,
  deliverRaw,
  knobs,
  outboxNamed,
  PAYMENT,
  rows,
  seedCheckout,
  session,
  sign,
  startCheckout,
  waitForKnob,
} from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const hex = () => randomBytes(4).toString('hex');
const payloadOf = (row) => (typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : row.payload_json);

test('webhook before browser return, and webhook signature rules, on PostgreSQL', {
  skip: skipPg || (!BUNDLE && 'PG_PLUGIN_BUNDLE is not set'),
}, async (t) => {
  const commerce = await bootRaces(t);

  await t.test('a webhook that arrives before the browser returns ends in exactly one order', async () => {
    const { cartId } = await seedCheckout(commerce, { stock: 5 });
    const attemptId = `race-webhook-${hex()}`;
    await control(commerce, { gate: 'closed', outcome: 'authorized', authorize_waiting: '0' });
    const started = await startCheckout(commerce, { attemptId, cartId });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    assert.equal(started.body.state, 'session_open');
    const sessionId = (await attemptRow(commerce, attemptId)).session_id;

    // The browser's complete call reaches the provider and waits there.
    const browser = completeCheckout(commerce, { attemptId });
    await waitForKnob(() => knobs(commerce), 'authorize_waiting', '1', 'the browser call to reach authorize');

    // The provider's signed event arrives first and the webhook path places the order.
    const event = JSON.stringify({ id: `evt-${hex()}`, session_id: sessionId, status: 'authorized' });
    const delivered = await deliverRaw(commerce, event);
    assert.equal(delivered.status, 200, delivered.text);
    const ordersOf = async () => (await rows(commerce, 'orders', 'orders')).filter((o) => o.attempt_id === attemptId);
    await waitFor(async () => (await ordersOf()).length === 1, {
      timeout: 3_500,
      interval: 25,
      description: 'the webhook path to place the order while the browser waits',
    });

    // Now the provider answers the browser's call.
    await control(commerce, { gate: 'open' });
    const answer = await browser;
    assert.equal(answer.status, 201, JSON.stringify(answer.body));

    const orders = await ordersOf();
    assert.equal(orders.length, 1, 'exactly one order');
    assert.equal(answer.body.id, orders[0].id, 'the browser gets the order the webhook placed');
    const authorizations = (await rows(commerce, 'orders', 'payments')).filter(
      (row) => row.attempt_id === attemptId && row.kind === 'authorization',
    );
    assert.equal(authorizations.length, 1, 'one authorization ledger row');
    const placed = (await outboxNamed(commerce, 'order.placed')).filter(
      (row) => payloadOf(row).order_id === orders[0].id,
    );
    assert.equal(placed.length, 1, 'one order.placed event');
    assert.equal((await attemptRow(commerce, attemptId)).state, 'placed');
    assert.equal(await callCount(commerce, 'authorize'), 1, 'the provider was asked to pay once');
    const undo = (await rows(commerce, 'orders', 'payments')).filter(
      (row) => row.attempt_id === attemptId && ['void', 'capture', 'refund'].includes(row.kind),
    );
    assert.deepEqual(undo, [], 'no payment undo next to the order');
  });

  await t.test('webhook signature rules', async (t2) => {
    const { cartId } = await seedCheckout(commerce, { stock: 5 });
    const attemptId = `race-signature-${hex()}`;
    await control(commerce, { gate: 'open' });
    const started = await startCheckout(commerce, { attemptId, cartId });
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const sessionId = (await attemptRow(commerce, attemptId)).session_id;

    const snapshot = async () => {
      const stored = await session(commerce, sessionId);
      return {
        status: stored.status,
        version: stored.version,
        events: (await rows(commerce, PAYMENT, 'events')).length,
        announced: (await outboxNamed(commerce, 'payment.status_changed')).filter(
          (row) => payloadOf(row).session_id === sessionId,
        ).length,
        attempt: (await attemptRow(commerce, attemptId)).state,
      };
    };
    const paidEvent = () => JSON.stringify({ id: `evt-${hex()}`, session_id: sessionId, status: 'authorized' });

    await t2.test('a missing signature is refused and changes nothing', async () => {
      const before = await snapshot();
      const answer = await deliverRaw(commerce, paidEvent(), {});
      assert.equal(answer.status, 401, answer.text);
      assert.deepEqual(await snapshot(), before);
    });

    await t2.test('a wrong signature is refused and changes nothing', async () => {
      const before = await snapshot();
      const body = paidEvent();
      const answer = await deliverRaw(commerce, body, sign(body, { secret: 'another-fake-secret-for-the-test' }));
      assert.equal(answer.status, 401, answer.text);
      assert.deepEqual(await snapshot(), before);
    });

    await t2.test('a signature over a different body is refused and changes nothing', async () => {
      const before = await snapshot();
      const signed = paidEvent();
      const answer = await deliverRaw(commerce, paidEvent(), sign(signed));
      assert.equal(answer.status, 401, answer.text);
      assert.deepEqual(await snapshot(), before);
    });

    await t2.test('a signed event older than the tolerance is refused and changes nothing', async () => {
      const before = await snapshot();
      const body = paidEvent();
      const answer = await deliverRaw(commerce, body, sign(body, { timestamp: Math.floor(Date.now() / 1000) - 360 }));
      assert.equal(answer.status, 401, answer.text);
      assert.deepEqual(await snapshot(), before);
    });

    await t2.test('a signed event is applied once and a signed duplicate changes nothing', async () => {
      const before = await snapshot();
      const body = JSON.stringify({ id: `evt-${hex()}`, session_id: sessionId, status: 'requires_action' });
      const first = await deliverRaw(commerce, body);
      assert.equal(first.status, 200, first.text);
      assert.match(first.text, /"duplicate":false/);
      const applied = await snapshot();
      assert.equal(applied.status, 'requires_action');
      assert.equal(applied.events, before.events + 1);
      assert.equal(applied.announced, before.announced + 1);

      const again = await deliverRaw(commerce, body);
      assert.equal(again.status, 200, again.text);
      assert.match(again.text, /"duplicate":true/);
      assert.deepEqual(await snapshot(), applied);
    });
  });
});
