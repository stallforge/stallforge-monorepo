// @ts-nocheck
// The stock hold expires while the provider is still authorizing and another cart takes the last unit: no order, the
// payment undone (void, or capture then refund when the provider cannot void), the other cart keeps its stock.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { skipPg } from '../setup/commerce.mjs';
import {
  attemptRow,
  bootRaces,
  callCount,
  completeCheckout,
  control,
  inFuture,
  knobs,
  rows,
  seedCheckout,
  session,
  startCheckout,
  sweepHolds,
  takeStock,
  waitForKnob,
} from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const HOUR = 60 * 60 * 1000;

test('a hold that expires during authorization, on PostgreSQL', {
  skip: skipPg || (!BUNDLE && 'PG_PLUGIN_BUNDLE is not set'),
}, async (t) => {
  const commerce = await bootRaces(t);

  for (const voidSupported of [true, false]) {
    const how = voidSupported ? 'voided' : 'captured then refunded';
    await t.test(`ends with no order and the payment ${how}`, async () => {
      const { cartId, variantId } = await seedCheckout(commerce, { stock: 1 });
      const attemptId = `race-hold-${voidSupported ? 'void' : 'refund'}-${randomBytes(3).toString('hex')}`;
      const otherCart = `${attemptId}-other`;
      await control(commerce, {
        gate: 'closed',
        outcome: 'authorized',
        authorize_waiting: '0',
        void_supported: voidSupported ? '1' : '0',
      });
      const started = await startCheckout(commerce, { attemptId, cartId });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const sessionId = (await attemptRow(commerce, attemptId)).session_id;
      const counts = {
        voidPayment: await callCount(commerce, 'voidPayment'),
        capture: await callCount(commerce, 'capture'),
        refund: await callCount(commerce, 'refund'),
      };

      // Authorization is in flight when the hold expires and another cart takes the only unit.
      const browser = completeCheckout(commerce, { attemptId });
      await waitForKnob(() => knobs(commerce), 'authorize_waiting', '1', 'the browser call to reach authorize');
      const swept = await sweepHolds(commerce, inFuture(HOUR));
      assert.equal(swept.error, undefined, JSON.stringify(swept));
      const ours = (await rows(commerce, 'inventory', 'reservations')).filter((row) => row.attempt_id === attemptId);
      assert.ok(ours.length > 0 && ours.every((row) => row.state === 'released'), 'the sweep released our hold');
      const other = await takeStock(commerce, { attemptId: otherCart, variantId });
      assert.equal(other.error, undefined, 'the other cart gets the stock');
      assert.equal(other.result.state, 'held');

      await control(commerce, { gate: 'open' });
      const answer = await browser;
      assert.equal(answer.status, 409, JSON.stringify(answer.body));

      assert.deepEqual(
        (await rows(commerce, 'orders', 'orders')).filter((row) => row.attempt_id === attemptId),
        [],
        'no order',
      );
      const attempt = await attemptRow(commerce, attemptId);
      assert.equal(attempt.state, 'failed');
      assert.equal(attempt.error_code, 'hold_expired');

      const undo = (await rows(commerce, 'orders', 'payments')).filter((row) => row.attempt_id === attemptId);
      const stepOf = (kind) => undo.find((row) => row.kind === kind)?.status;
      if (voidSupported) {
        assert.equal((await session(commerce, sessionId)).status, 'canceled');
        assert.equal(stepOf('void'), 'succeeded');
        assert.equal((await callCount(commerce, 'voidPayment')) - counts.voidPayment, 1);
        assert.equal((await callCount(commerce, 'refund')) - counts.refund, 0);
      } else {
        assert.equal((await session(commerce, sessionId)).status, 'refunded');
        assert.equal(stepOf('void'), 'not_supported');
        assert.equal(stepOf('capture'), 'succeeded');
        assert.equal(stepOf('refund'), 'succeeded');
        assert.equal((await callCount(commerce, 'capture')) - counts.capture, 1);
        assert.equal((await callCount(commerce, 'refund')) - counts.refund, 1);
      }

      const reservations = await rows(commerce, 'inventory', 'reservations');
      const theirs = reservations.filter((row) => row.attempt_id === otherCart);
      assert.equal(theirs.length, 1);
      assert.equal(theirs[0].state, 'held', 'the other cart keeps its stock');
      assert.deepEqual(
        reservations.filter(
          (row) => row.attempt_id.startsWith(attemptId) && row.attempt_id !== otherCart && row.state !== 'released',
        ),
        [],
        'nothing of ours is held or committed',
      );
    });
  }
});
