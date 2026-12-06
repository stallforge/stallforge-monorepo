import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterEach, describe, test } from 'node:test';
import type { PluginContext } from '#sdk';
import { completeAttempt, loadAttempt, startAttempt } from '../src/attempt.ts';
import { setKillAfter } from '../src/checkout.ts';
import { handlers } from '../src/index.ts';
import { reconcileCheckouts } from '../src/reconcile.ts';
import { fakePorts } from './support/fake-ports.ts';
import { type Stub, stubCtx } from './support/stub-ctx.ts';

const MIN = 60_000;
const start = { attempt_id: 'att-1', cart_id: 'cart-1', payments: [{ provider: 'p', amount: null }] };
const browser = { attempt_id: 'att-1', source: 'browser' as const, tokens: ['tok_ok'] };
const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));

afterEach(() => setKillAfter(null));

async function opened(options: Parameters<typeof stubCtx>[0] = {}): Promise<Stub> {
  const s = stubCtx(options);
  await startAttempt(s.sdk, start);
  return s;
}

/** The provider authorized, the attempt row says so, and the process stopped before the order existed. */
async function authorized(options: Parameters<typeof stubCtx>[0] = {}): Promise<Stub> {
  const s = await opened(options);
  setKillAfter('authorize');
  await assert.rejects(completeAttempt(s.sdk, browser), /killed after authorize/);
  setKillAfter(null);
  assert.equal((await attempt(s)).state, 'authorized');
  return s;
}

async function attempt(s: Stub, id = 'att-1') {
  const row = (await s.rows('checkout_attempts')).find((item) => item.attempt_id === id);
  assert.ok(row, `attempt ${id} exists`);
  return row;
}

const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const run = (s: Stub, ms: number, ports = fakePorts().ports) => reconcileCheckouts(s.sdk, { now: later(ms) }, ports);
const undoRows = async (s: Stub) =>
  (await s.rows('payments')).filter((row) => ['void', 'capture', 'refund'].includes(String(row.kind)));

describe('reconcileCheckouts: authorized attempts', () => {
  test('an authorized attempt past the quiet time gets exactly one order', async () => {
    const s = await authorized();
    const summary = await run(s, 5 * MIN);
    assert.equal(summary.placed, 1);
    assert.equal((await attempt(s)).state, 'placed');
    assert.equal((await s.rows('orders')).length, 1);
    assert.equal(s.slotCalls('authorize').length, 1, 'the job never pays again');
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
  });

  test('an authorized attempt younger than the quiet time is left alone', async () => {
    const s = await authorized();
    const { ports, log } = fakePorts();
    const summary = await run(s, 30_000, ports);
    assert.equal(summary.scanned, 1);
    assert.equal(summary.placed, 0);
    assert.deepEqual(log.completed, []);
    assert.equal((await attempt(s)).state, 'authorized');
  });

  test('the quiet time comes from the reconcile_after_seconds setting', async () => {
    const s = await authorized({ settings: { reconcile_after_seconds: 600 } });
    assert.equal((await run(s, 5 * MIN)).placed, 0);
    assert.equal((await attempt(s)).state, 'authorized');
    assert.equal((await run(s, 11 * MIN)).placed, 1);
    assert.equal((await attempt(s)).state, 'placed');
  });

  test('an authorized attempt whose stock cannot be held again is voided and ends hold_expired', async () => {
    const s = await authorized();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    const summary = await run(s, 5 * MIN);
    assert.equal(summary.failed, 1);
    const row = await attempt(s);
    assert.equal(row.state, 'failed');
    assert.equal(row.error_code, 'hold_expired');
    assert.equal(s.slotCalls('voidPayment').length, 1);
    assert.equal((await s.rows('orders')).length, 0);
  });

  test('the same lost stock with a provider that cannot void is captured and then refunded', async () => {
    const s = await authorized();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    s.provider.voidSupported = false;
    assert.equal((await run(s, 5 * MIN)).failed, 1);
    assert.equal((await attempt(s)).state, 'failed');
    assert.equal(s.slotCalls('capture').length, 1);
    assert.equal(s.slotCalls('refund').length, 1);
    assert.equal((await s.rows('orders')).length, 0);
  });

  test('an attempt whose undo did not finish is retried by the next run and finishes', async () => {
    const s = await opened();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    s.provider.voidSupported = false;
    s.provider.failNext.set('capture', 'unavailable');
    assert.deepEqual(await completeAttempt(s.sdk, browser), { state: 'failed', code: 'hold_expired', undone: false });
    assert.equal((await attempt(s)).state, 'authorized');

    const summary = await run(s, 5 * MIN);
    assert.equal(summary.failed, 1);
    assert.equal((await attempt(s)).state, 'failed');
    assert.equal(s.slotCalls('refund').length, 1);
    assert.equal((await s.rows('orders')).length, 0);
  });

  test('an attempt that crashed mid-undo after the provider voided settles without a second voidPayment', async () => {
    const s = await authorized();
    s.stock.expire('att-1');
    s.stock.reserveConflict = true;
    const current = await attempt(s);
    await s.sdk.data.update({
      table: 'checkout_attempts',
      id: current.id,
      patch: { undo_reason: 'hold_expired' },
      expected_version: current.version,
    });
    s.provider.status = 'canceled';
    await s.seed('payments', {
      order_id: null,
      attempt_id: 'att-1',
      tender: 0,
      provider: 'p',
      kind: 'void',
      amount: '1000',
      status: 'pending',
      provider_ref: 'ps_1',
      op_key: 'undo-void:att-1:0',
      error_code: null,
    });

    const summary = await run(s, 5 * MIN);
    assert.equal(summary.failed, 1);
    assert.equal((await attempt(s)).state, 'failed');
    assert.equal(s.slotCalls('voidPayment').length, 0);
    assert.equal((await undoRows(s))[0]?.status, 'succeeded');
  });
});

describe('reconcileCheckouts: open payment sessions', () => {
  for (const status of ['authorized', 'captured']) {
    test(`a session the provider reports ${status} gets its order without a second authorize`, async () => {
      const s = await opened();
      s.provider.status = status;
      const summary = await run(s, 5 * MIN);
      assert.equal(summary.placed, 1);
      assert.equal((await attempt(s)).state, 'placed');
      assert.equal((await s.rows('orders')).length, 1);
      assert.equal(s.slotCalls('authorize').length, 0);
    });
  }

  for (const status of ['declined', 'canceled']) {
    test(`a session the provider reports ${status} ends failed and gives the stock back`, async () => {
      const s = await opened();
      s.provider.status = status;
      const summary = await run(s, 5 * MIN);
      assert.equal(summary.failed, 1);
      assert.equal((await attempt(s)).state, 'failed');
      assert.equal(s.stock.holds.get('att-1'), 'released');
      assert.equal((await s.rows('orders')).length, 0);
    });
  }

  for (const status of ['created', 'requires_action']) {
    test(`a ${status} session younger than the session lifetime stays open with its stock`, async () => {
      const s = await opened();
      s.provider.status = status;
      const summary = await run(s, 10 * MIN);
      assert.equal(summary.open, 1);
      assert.equal((await attempt(s)).state, 'session_open');
      assert.equal(s.stock.holds.get('att-1'), 'held');
    });

    test(`a ${status} session older than the session lifetime is abandoned and its stock given back`, async () => {
      const s = await opened();
      s.provider.status = status;
      const summary = await run(s, 31 * MIN);
      assert.equal(summary.abandoned, 1);
      assert.equal((await attempt(s)).state, 'abandoned');
      assert.equal(s.stock.holds.get('att-1'), 'released');
      assert.equal((await s.rows('orders')).length, 0);
      assert.equal(s.slotCalls('authorize').length, 0);
    });
  }

  test('an abandoned attempt is not looked at again', async () => {
    const s = await opened();
    s.provider.status = 'created';
    await run(s, 31 * MIN);
    const { ports, log } = fakePorts();
    const summary = await run(s, 40 * MIN, ports);
    assert.equal(summary.scanned, 0);
    assert.deepEqual(log.completed, []);
  });
});

describe('reconcileCheckouts: placed attempts and overlap', () => {
  test('a placed attempt is left alone: no second order and no payment undo', async () => {
    const s = await opened();
    assert.equal((await completeAttempt(s.sdk, browser)).state, 'placed');
    const slotCallsBefore = s.calls.filter((call) => call.kind === 'slot').length;
    const { ports, log } = fakePorts();
    const summary = await run(s, 60 * MIN, ports);
    assert.equal(summary.scanned, 0);
    assert.deepEqual(log.completed, []);
    assert.equal(s.calls.filter((call) => call.kind === 'slot').length, slotCallsBefore);
    assert.equal((await s.rows('orders')).length, 1);
    assert.deepEqual(await undoRows(s), []);
    assert.equal(s.slotCalls('voidPayment').length, 0);
  });

  test('two overlapping runs make one order', async () => {
    const s = await authorized();
    const [first, second] = await Promise.all([run(s, 5 * MIN), run(s, 5 * MIN)]);
    assert.equal(first.errors + second.errors, 0);
    assert.equal((await s.rows('orders')).length, 1);
    assert.equal((await attempt(s)).state, 'placed');
    assert.equal(s.emitted.filter((event) => event.name === 'order.placed').length, 1);
    assert.deepEqual(await undoRows(s), []);
  });

  test('one run resolves at most 100 attempts and the next run takes the rest', async () => {
    const s = stubCtx();
    for (let i = 0; i < 120; i += 1) await s.seed('checkout_attempts', { attempt_id: `a${i}`, state: 'authorized' });
    const { ports, log } = fakePorts({
      async complete(sdk, input) {
        const row = await loadAttempt(sdk, input.attempt_id);
        await sdk.data.update({
          table: 'checkout_attempts',
          id: row.id,
          patch: { state: 'placed' },
          expected_version: row.version,
        });
        return { state: 'placed', order_id: `ord-${input.attempt_id}` };
      },
    });
    assert.equal((await run(s, 5 * MIN, ports)).placed, 100);
    assert.equal(log.completed.length, 100);
    assert.equal((await run(s, 5 * MIN, ports)).placed, 20);
    assert.equal(new Set(log.completed).size, 120);
  });

  test('a failing attempt is audited and counted and does not stop the others', async () => {
    const s = stubCtx();
    await s.seed('checkout_attempts', { attempt_id: 'a1', state: 'authorized' });
    await s.seed('checkout_attempts', { attempt_id: 'a2', state: 'authorized' });
    const { ports, log } = fakePorts({
      async complete(_sdk, input) {
        if (input.attempt_id === 'a1') throw Object.assign(new Error('provider down'), { code: 'unavailable' });
        return { state: 'placed', order_id: 'ord-a2' };
      },
    });
    const summary = await run(s, 5 * MIN, ports);
    assert.equal(summary.errors, 1);
    assert.equal(summary.placed, 1);
    assert.deepEqual(log.completed.sort(), ['a1', 'a2']);
    assert.deepEqual(s.audit, [{ action: 'orders.reconcile_failed', target: 'a1', details: { code: 'unavailable' } }]);
  });
});

describe('reconcile job and service', () => {
  const ctxOf = (s: Stub) => ({ sdk: s.sdk }) as unknown as PluginContext;

  test('the manifest declares the job every 60 seconds, the service and the quiet-time setting', () => {
    const job = (manifest.jobs ?? []).find((item: { id: string }) => item.id === 'reconcile-checkouts');
    assert.ok(job, 'the reconcile-checkouts job is declared');
    assert.equal(job.every_ms, 60_000);
    assert.equal(typeof (handlers as Record<string, unknown>)[job.handler], 'function');
    const service = manifest.services.find((item: { name: string }) => item.name === 'reconcile_checkouts');
    assert.ok(service, 'the reconcile_checkouts service is declared');
    assert.equal(typeof (handlers as Record<string, unknown>)[service.handler], 'function');
    const setting = manifest.settings.find((item: { key: string }) => item.key === 'reconcile_after_seconds');
    assert.ok(setting, 'the reconcile_after_seconds setting is declared');
    assert.equal(setting.type, 'number');
    assert.equal(setting.default, 120);
  });

  test('the service takes a later time and resolves a stale attempt', async () => {
    const s = await authorized();
    const summary = (await handlers.reconcileCheckouts({ now: later(5 * MIN) }, ctxOf(s))) as Record<string, number>;
    assert.equal(summary.placed, 1);
    assert.equal((await attempt(s)).state, 'placed');
  });

  test('the service refuses a time that is not an ISO date', async () => {
    const s = stubCtx();
    await assert.rejects(handlers.reconcileCheckouts({ now: 'soon' }, ctxOf(s)), { code: 'bad_input' });
  });

  test('the job uses the wall clock, so a fresh attempt is left alone', async () => {
    const s = await authorized();
    const summary = (await handlers.reconcileCheckoutsJob(null, ctxOf(s))) as Record<string, number>;
    assert.equal(summary.scanned, 1);
    assert.equal(summary.placed, 0);
    assert.equal((await attempt(s)).state, 'authorized');
  });
});
