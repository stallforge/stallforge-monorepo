import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { allocateOrderNumber, pickMode, purgeTestOrders, readMode, seriesFor } from '../src/numbering.ts';
import { initialChange } from '../src/transitions.ts';
import { memorySdk, SCOPE } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const PHRASE = 'purge test orders';
const seriesDefs = [
  { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
  { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
];
const harness = (settings: Record<string, string> = {}) =>
  memorySdk({ plugin: 'orders', manifests: [manifest], settings, seriesDefs });
const rejectsCode = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: { code?: string }) => error.code === code);

async function placed(h: ReturnType<typeof harness>, n: number, mode: 'test' | 'live') {
  const attemptId = `att_${n}`;
  const issued = await allocateOrderNumber(h.sdk, { attemptId, mode });
  const order = await h.seed('orders', {
    state: 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    return_state: 'none',
    attempt_id: attemptId,
    number: issued.number,
    series: issued.series,
    is_test: mode === 'test',
  });
  await h.sdk.data.insert(initialChange(order.id, 'placed', '2030-01-01T00:00:00.000Z', 'system'));
  await h.seed('order_lines', { order_id: order.id });
  await h.seed('payments', {
    order_id: order.id,
    kind: 'authorization',
    status: 'succeeded',
    op_key: `auth:${attemptId}`,
  });
  await h.seed('order_transitions', { order_id: order.id });
  await h.seed('checkout_attempts', { attempt_id: attemptId, order_id: order.id });
  return order;
}
const CHILD_TABLES = ['order_lines', 'payments', 'order_transitions', 'order_changes', 'checkout_attempts'];

describe('number series', () => {
  test('series names follow the mode and the mode defaults to test', async () => {
    assert.equal(seriesFor('live'), 'order');
    assert.equal(seriesFor('test'), 'order_test');
    assert.equal(await readMode(harness().sdk), 'test');
    assert.equal(await readMode(harness({ mode: 'live' }).sdk), 'live');
  });

  test('a retry returns the same number and leaves no gap', async () => {
    const h = harness();
    const first = await allocateOrderNumber(h.sdk, { attemptId: 'a1', mode: 'live' });
    const retry = await allocateOrderNumber(h.sdk, { attemptId: 'a1', mode: 'live' });
    const next = await allocateOrderNumber(h.sdk, { attemptId: 'a2', mode: 'live' });
    assert.equal(retry.number, first.number);
    assert.equal(next.number, 'ORD-000002');
  });

  test('live and test count separately', async () => {
    const h = harness();
    assert.equal((await allocateOrderNumber(h.sdk, { attemptId: 'a1', mode: 'live' })).number, 'ORD-000001');
    assert.equal((await allocateOrderNumber(h.sdk, { attemptId: 'a1', mode: 'test' })).number, 'TEST-000001');
  });

  test('an attempt keeps the mode it started with', async () => {
    const h = harness({ mode: 'live' });
    assert.equal(await pickMode(h.sdk, { is_test: true }), 'test');
    assert.equal(await pickMode(h.sdk, { is_test: false }), 'live');
    assert.equal(await pickMode(h.sdk, null), 'live');
  });

  test('the same number cannot be stored twice in one series', async () => {
    const h = harness();
    await h.seed('orders', { series: 'order', number: 'ORD-000001', attempt_id: 'x1', is_test: false });
    await assert.rejects(
      h.seed('orders', { series: 'order', number: 'ORD-000001', attempt_id: 'x2', is_test: false }),
      { code: 'conflict' },
    );
  });

  test('the same formatted number can exist in live and test series', async () => {
    const h = harness();
    await h.seed('orders', { series: 'order', number: 'SHARED-1', attempt_id: 'x1', is_test: false });
    const other = await h.seed('orders', {
      series: 'order_test',
      number: 'SHARED-1',
      attempt_id: 'x2',
      is_test: true,
    });
    assert.equal(other.number, 'SHARED-1');
    assert.equal(h.count('orders'), 2);
  });
});

describe('purge of test orders', () => {
  test('a wrong or missing phrase deletes and voids nothing', async () => {
    const h = harness();
    await placed(h, 1, 'test');
    for (const confirm of [undefined, '', 'purge', 'PURGE TEST ORDERS']) {
      await rejectsCode(purgeTestOrders(h.sdk, { confirm, actor: 'staff' }), 'bad_input');
    }
    assert.equal(h.count('orders'), 1);
    assert.equal(h.numbers.issued(SCOPE, 'order_test').filter((n: { voided_at: unknown }) => n.voided_at).length, 0);
  });

  test('deletes only test rows, voids their numbers and keeps the live order', async () => {
    const h = harness();
    await placed(h, 1, 'test');
    await placed(h, 2, 'test');
    const live = await placed(h, 3, 'live');
    const result = await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    assert.equal(result.orders, 2);
    assert.equal(result.numbers_voided, 2);
    assert.equal(result.remaining, false);
    assert.equal(h.count('orders'), 1);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: live.id })).number, 'ORD-000001');
    for (const table of CHILD_TABLES) assert.equal(h.count(table), 1, table);
    const test = h.numbers.issued(SCOPE, 'order_test');
    assert.equal(test.length, 2);
    assert.ok(test.every((n: { voided_at: unknown; void_reason: unknown }) => n.voided_at && n.void_reason));
    assert.equal(h.numbers.issued(SCOPE, 'order')[0].voided_at, null);
  });

  test('a voided number is never allocated again', async () => {
    const h = harness();
    await placed(h, 1, 'test');
    await placed(h, 2, 'test');
    await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    const next = await allocateOrderNumber(h.sdk, { attemptId: 'att_9', mode: 'test' });
    assert.equal(next.number, 'TEST-000003');
    assert.equal(h.numbers.issued(SCOPE, 'order_test').length, 3);
  });

  test('a second run, and a run after one number was already void, both finish', async () => {
    const h = harness();
    const order = await placed(h, 1, 'test');
    await h.sdk.numbers.void({
      series: 'order_test',
      number: order.number,
      reason: 'earlier run',
      document_type: 'order',
      document_id: 'att_1',
    });
    const first = await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    const second = await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    assert.equal(first.orders, 1);
    assert.deepEqual([second.orders, second.numbers_voided], [0, 0]);
  });

  test('one call takes at most 100 orders and says when more remain', async () => {
    const h = harness();
    for (let n = 1; n <= 105; n += 1) await h.seed('orders', { is_test: true, attempt_id: `b${n}` });
    const first = await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    assert.deepEqual([first.orders, first.remaining], [100, true]);
    const second = await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    assert.deepEqual([second.orders, second.remaining], [5, false]);
  });

  test('children above one batch are deleted in several batches', async () => {
    const h = harness();
    const order = await placed(h, 1, 'test');
    for (let seq = 2; seq <= 130; seq += 1)
      await h.seed('order_changes', { order_id: order.id, seq, kind: 'transition' });
    await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    assert.equal(h.count('order_changes'), 0);
    assert.equal(h.count('orders'), 0);
  });

  test('writes one audit entry with the counts', async () => {
    const h = harness();
    await placed(h, 1, 'test');
    await purgeTestOrders(h.sdk, { confirm: PHRASE, actor: 'staff' });
    assert.equal(h.audit.length, 1);
    assert.equal(h.audit[0].action, 'orders.purge_test');
    assert.equal((h.audit[0].details as { orders: number }).orders, 1);
  });

  test('the source never deletes from the number series', () => {
    const text = readFileSync(new URL('../src/numbering.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(text, /numbers\.(delete|update)/);
  });
});
