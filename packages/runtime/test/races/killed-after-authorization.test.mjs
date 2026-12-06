// @ts-nocheck
// A process killed with SIGKILL right after the payment was authorized and written onto the attempt, before any order
// exists. After a restart the reconciliation job finishes it: one order when the stock can still be held, the
// payment voided when another cart took the stock meanwhile. Never both.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { skipPg } from '../setup/commerce.mjs';
import { waitFor } from '../support/wait.mjs';
import {
  attemptRow,
  bootRaces,
  callCount,
  completeBody,
  completeHeaders,
  control,
  inFuture,
  ORIGIN,
  outboxNamed,
  PAYMENT,
  reconcileNow,
  rows,
  seedCheckout,
  session,
  startCheckout,
  sweepHolds,
  takeStock,
} from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'kill-child.mjs');
const MINUTE = 60 * 1000;
const payloadOf = (row) => (typeof row.payload_json === 'string' ? JSON.parse(row.payload_json) : row.payload_json);

/** Boots the kernel in a child process on the same data folder and database. */
async function spawnChild(t, commerce) {
  const child = fork(
    CHILD,
    [
      JSON.stringify({
        dataDir: commerce.dataDir,
        imageDir: commerce.imageDir,
        masterKey: commerce.masterKey,
        admin: { email: commerce.admin.email, password: commerce.admin.password },
      }),
    ],
    { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] },
  );
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  const exited = once(child, 'exit');
  const pending = new Map();
  let next = 0;
  child.on('message', (message) => {
    const waiter = pending.get(message.id);
    if (waiter === undefined) return;
    pending.delete(message.id);
    if (message.ok) waiter.resolve(message.result);
    else waiter.reject(new Error(message.error));
  });
  const ask = (message) =>
    new Promise((resolve, reject) => {
      next += 1;
      pending.set(next, { resolve, reject });
      child.send({ ...message, id: next });
    });
  const [ready] = await Promise.race([
    once(child, 'message'),
    exited.then(([code, signal]) => {
      throw new Error(`the child stopped before it was ready (${code ?? signal})`);
    }),
  ]);
  assert.equal(ready.ready, true, ready.error);
  return {
    child,
    exited,
    call: (method, route, options = {}) => ask({ op: 'call', method, route, ...options }),
    rows: async (plugin, table) => (await ask({ op: 'rows', plugin, table })).items,
  };
}

test('a process killed after authorization recovers on PostgreSQL', {
  skip: skipPg || (!BUNDLE && 'PG_PLUGIN_BUNDLE is not set'),
}, async (t) => {
  const commerce = await bootRaces(t);

  for (const stockKept of [true, false]) {
    const outcome = stockKept ? 'exactly one order' : 'no order and the payment voided';
    await t.test(`ends in ${outcome} when the stock ${stockKept ? 'is still there' : 'was taken'}`, async (t2) => {
      const { cartId, variantId } = await seedCheckout(commerce, { stock: 1 });
      const attemptId = `race-kill-${stockKept ? 'kept' : 'lost'}-${randomBytes(3).toString('hex')}`;
      const otherCart = `${attemptId}-other`;
      await control(commerce, {
        gate: 'open',
        outcome: 'authorized',
        void_supported: '1',
        block_get_status: '1',
        blocked: '0',
        unblock: '0',
        authorized: '0',
      });
      const started = await startCheckout(commerce, { attemptId, cartId });
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const sessionId = (await attemptRow(commerce, attemptId)).session_id;
      const voidsBefore = await callCount(commerce, 'voidPayment');

      // The browser's complete call runs in a second process that is killed inside the provider's status check.
      await commerce.h.stop();
      const remote = await spawnChild(t2, commerce);
      remote
        .call('POST', '/plugins/orders/store/checkout/complete', {
          headers: { Origin: ORIGIN, 'X-Publishable-Key': commerce.publishableKey, ...completeHeaders(attemptId) },
          body: completeBody(attemptId),
        })
        .catch(() => undefined);
      const remoteKnobs = async () =>
        Object.fromEntries((await remote.rows(PAYMENT, 'knobs')).map((row) => [row.name, row.value]));
      await waitFor(
        async () => {
          const seen = await remoteKnobs();
          return seen.authorized === '1' && seen.blocked === '1';
        },
        { timeout: 20_000, interval: 25, description: 'the child to authorize and block in getStatus' },
      );
      const inFlight = (await remote.rows('orders', 'checkout_attempts')).find((row) => row.attempt_id === attemptId);
      assert.equal(inFlight.state, 'authorized');
      remote.child.kill('SIGKILL');
      const [code, signal] = await remote.exited;
      assert.equal(signal, 'SIGKILL', `the child ended by signal, not code ${code}`);

      // Restart: the attempt is authorized with the provider reference and has no order.
      await commerce.restart();
      const after = await attemptRow(commerce, attemptId);
      assert.equal(after.state, 'authorized');
      assert.equal(after.provider_ref, sessionId);
      const ordersOf = async () => (await rows(commerce, 'orders', 'orders')).filter((o) => o.attempt_id === attemptId);
      assert.deepEqual(await ordersOf(), [], 'no order before reconciliation');
      assert.equal((await session(commerce, sessionId)).status, 'authorized');

      if (!stockKept) {
        const swept = await sweepHolds(commerce, inFuture(60 * MINUTE));
        assert.equal(swept.error, undefined, JSON.stringify(swept));
        const other = await takeStock(commerce, { attemptId: otherCart, variantId });
        assert.equal(other.error, undefined, 'the other cart gets the stock');
        assert.equal(other.result.state, 'held');
      }
      await control(commerce, { unblock: '1' });

      // Past reconcile_after_seconds the job finishes the attempt.
      const first = await reconcileNow(commerce, inFuture(10 * MINUTE));
      assert.equal(first.error, undefined, JSON.stringify(first));
      assert.equal(first.result.errors, 0, JSON.stringify(first.result));

      const settle = async () => {
        const attempt = await attemptRow(commerce, attemptId);
        const orders = await ordersOf();
        return { state: attempt.state, error_code: attempt.error_code ?? null, orders: orders.length };
      };
      const settled = await settle();
      if (stockKept) {
        assert.deepEqual(settled, { state: 'placed', error_code: null, orders: 1 });
        const [order] = await ordersOf();
        const placed = (await outboxNamed(commerce, 'order.placed')).filter(
          (row) => payloadOf(row).order_id === order.id,
        );
        assert.equal(placed.length, 1, 'one order.placed event');
        assert.equal((await session(commerce, sessionId)).status, 'authorized');
        assert.equal((await callCount(commerce, 'voidPayment')) - voidsBefore, 0, 'no payment undo');
      } else {
        assert.deepEqual(settled, { state: 'failed', error_code: 'hold_expired', orders: 0 });
        assert.equal((await session(commerce, sessionId)).status, 'canceled');
        const undo = (await rows(commerce, 'orders', 'payments')).filter((row) => row.attempt_id === attemptId);
        assert.equal(undo.find((row) => row.kind === 'void')?.status, 'succeeded');
        const theirs = (await rows(commerce, 'inventory', 'reservations')).filter(
          (row) => row.attempt_id === otherCart,
        );
        assert.equal(theirs[0]?.state, 'held', 'the other cart keeps its stock');
      }

      // A second run changes nothing.
      const voids = await callCount(commerce, 'voidPayment');
      const second = await reconcileNow(commerce, inFuture(20 * MINUTE));
      assert.equal(second.error, undefined, JSON.stringify(second));
      assert.equal(second.result.errors, 0);
      assert.deepEqual(await settle(), settled);
      assert.equal(await callCount(commerce, 'voidPayment'), voids);
    });
  }
});
