import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  applyOrderChange,
  ensureInitialChange,
  initialChange,
  placementStates,
  transitionOrder,
} from '../src/transitions.ts';
import { memorySdk } from './support/memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
const rejectsCode = (promise: Promise<unknown>, code: string) =>
  assert.rejects(promise, (error: { code?: string }) => error.code === code);

async function newOrder(h: ReturnType<typeof memorySdk>, overrides: Record<string, unknown> = {}) {
  const order = await h.seed('orders', {
    state: 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    return_state: 'none',
    ...overrides,
  });
  await h.sdk.data.insert(initialChange(order.id, 'placed', '2030-01-01T00:00:00.000Z', 'system'));
  return order;
}

const harness = (extra: Record<string, unknown> = {}) =>
  memorySdk({ plugin: 'orders', manifests: [manifest], ...extra });

describe('default state sets', () => {
  test('the manifest declares four dimensions', () => {
    assert.deepEqual(Object.keys(manifest.states).sort(), ['fulfillment', 'order', 'payment', 'return']);
    assert.ok(manifest.states.order.add.includes('draft'));
    assert.deepEqual(manifest.states.return.add, ['none']);
  });

  for (const [dimension, from, to, allowed] of [
    ['order', 'open', 'completed', true],
    ['order', 'open', 'canceled', true],
    ['order', 'pending', 'open', true],
    ['order', 'draft', 'open', true],
    ['order', 'canceled', 'open', false],
    ['order', 'completed', 'open', false],
    ['payment', 'authorized', 'captured', true],
    ['payment', 'authorized', 'voided', true],
    ['payment', 'captured', 'refunded', true],
    ['payment', 'partially_refunded', 'partially_refunded', true],
    ['payment', 'refunded', 'captured', false],
    ['payment', 'refunded', 'partially_refunded', false],
    ['fulfillment', 'unfulfilled', 'fulfilled', true],
    ['fulfillment', 'canceled', 'fulfilled', false],
  ] as const) {
    test(`${dimension}: ${from} to ${to} is ${allowed ? 'allowed' : 'refused'}`, async () => {
      const h = harness();
      const check = h.sdk.states.check({ dimension, from, to });
      if (allowed) assert.deepEqual(await check, { allowed: true });
      else await rejectsCode(check, 'conflict');
    });
  }

  test('a state added by another plugin joins the union', async () => {
    const extra = {
      name: 'disputes',
      states: { payment: { add: ['disputed'], transitions: [{ from: 'captured', to: 'disputed' }] } },
    };
    const h = memorySdk({ plugin: 'orders', manifests: [manifest, extra] });
    assert.deepEqual(await h.sdk.states.check({ dimension: 'payment', from: 'captured', to: 'disputed' }), {
      allowed: true,
    });
  });
});

describe('placement states', () => {
  test('each authorization outcome maps to its dimensions', () => {
    const rest = { fulfillment_state: 'unfulfilled', return_state: 'none' };
    assert.deepEqual(placementStates({ authorization: 'authorized' }), {
      state: 'open',
      payment_state: 'authorized',
      ...rest,
    });
    assert.deepEqual(placementStates({ authorization: 'captured' }), {
      state: 'open',
      payment_state: 'captured',
      ...rest,
    });
    assert.deepEqual(placementStates({ authorization: 'pending' }), {
      state: 'pending',
      payment_state: 'not_paid',
      ...rest,
    });
    assert.deepEqual(placementStates({ authorization: 'draft' }), {
      state: 'draft',
      payment_state: 'not_paid',
      ...rest,
    });
  });
});

describe('transitionOrder', () => {
  test('writes the order, one transition row and one change row together', async () => {
    const h = harness();
    const order = await newOrder(h);
    const next = await transitionOrder(h.sdk, {
      orderId: order.id,
      dimension: 'order',
      to: 'completed',
      reason: 'done',
      actor: 'staff-1',
    });
    assert.equal(next.state, 'completed');
    assert.equal(next.version, 2);
    const transitions = (await h.sdk.data.list({ table: 'order_transitions', where: { order_id: order.id } })).items;
    assert.equal(transitions.length, 1);
    assert.deepEqual(
      [
        transitions[0].dimension,
        transitions[0].from_state,
        transitions[0].to_state,
        transitions[0].actor,
        transitions[0].reason,
      ],
      ['order', 'open', 'completed', 'staff-1', 'done'],
    );
    const changes = (
      await h.sdk.data.list({ table: 'order_changes', where: { order_id: order.id }, order_by: { column: 'seq' } })
    ).items;
    assert.deepEqual(
      changes.map((c) => [c.seq, c.kind]),
      [
        [1, 'placed'],
        [2, 'transition'],
      ],
    );
    assert.equal(changes[1].seq, next.version);
  });

  test('a disallowed pair is conflict and writes nothing', async () => {
    const h = harness();
    const order = await newOrder(h, { state: 'canceled' });
    await rejectsCode(
      transitionOrder(h.sdk, { orderId: order.id, dimension: 'order', to: 'open', actor: 'staff-1' }),
      'conflict',
    );
    assert.equal(h.count('order_transitions'), 0);
    assert.equal(h.count('order_changes'), 1);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).version, 1);
  });

  test('a stale order from version_is is conflict with stale_version and writes nothing', async () => {
    const h = harness();
    const order = await newOrder(h);
    await transitionOrder(h.sdk, { orderId: order.id, dimension: 'fulfillment', to: 'fulfilled', actor: 'a' });
    const before = [h.count('order_transitions'), h.count('order_changes')];
    await assert.rejects(
      applyOrderChange(h.sdk, {
        order,
        transitions: [{ dimension: 'order', to: 'completed' }],
        kind: 'transition',
        actor: 'a',
      }),
      (error: { code?: string; details?: { reason?: string } }) =>
        error.code === 'conflict' && error.details?.reason === 'stale_version',
    );
    assert.deepEqual([h.count('order_transitions'), h.count('order_changes')], before);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).state, 'open');
  });

  test('version_conflict from the host also maps to conflict with stale_version', async () => {
    const h = harness();
    const order = await newOrder(h);
    const original = h.sdk.data.batch.bind(h.sdk.data);
    h.sdk.data.batch = async () => {
      throw Object.assign(new Error('stale'), { code: 'version_conflict' });
    };
    await assert.rejects(
      applyOrderChange(h.sdk, {
        order,
        transitions: [{ dimension: 'order', to: 'completed' }],
        kind: 'transition',
        actor: 'a',
      }),
      (error: { code?: string; details?: { reason?: string } }) =>
        error.code === 'conflict' && error.details?.reason === 'stale_version',
    );
    h.sdk.data.batch = original;
    assert.equal(h.count('order_transitions'), 0);
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).version, 1);
  });

  test('two parallel transitions from one read: one wins', async () => {
    const h = harness();
    const order = await newOrder(h);
    const results = await Promise.allSettled([
      transitionOrder(h.sdk, { orderId: order.id, dimension: 'order', to: 'completed', actor: 'a' }),
      transitionOrder(h.sdk, { orderId: order.id, dimension: 'order', to: 'canceled', actor: 'b' }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(h.count('order_changes'), 2);
    assert.equal(h.count('order_transitions'), 1);
  });

  test('ten transitions leave gapless change versions equal to the order version', async () => {
    const h = harness();
    const order = await newOrder(h);
    await transitionOrder(h.sdk, {
      orderId: order.id,
      dimension: 'fulfillment',
      to: 'partially_fulfilled',
      actor: 'a',
    });
    for (let i = 0; i < 9; i += 1) {
      await transitionOrder(h.sdk, {
        orderId: order.id,
        dimension: 'fulfillment',
        to: 'partially_fulfilled',
        actor: 'a',
      });
    }
    const changes = (
      await h.sdk.data.list({
        table: 'order_changes',
        where: { order_id: order.id },
        order_by: { column: 'seq' },
        limit: 50,
      })
    ).items;
    assert.deepEqual(
      changes.map((c) => c.seq),
      Array.from({ length: 11 }, (_, i) => i + 1),
    );
    assert.equal((await h.sdk.data.get({ table: 'orders', id: order.id })).version, 11);
  });

  test('the same seq cannot be written twice for one order', async () => {
    const h = harness();
    const order = await newOrder(h);
    await rejectsCode(
      h.sdk.data.insert(initialChange(order.id, 'placed', '2030-01-01T00:00:00.000Z', 'system')),
      'conflict',
    );
  });

  test('every orders table write from applyOrderChange is tagged', async () => {
    const h = harness();
    const order = await newOrder(h);
    h.orderWrites.length = 0;
    await transitionOrder(h.sdk, { orderId: order.id, dimension: 'order', to: 'completed', actor: 'a' });
    const tagged = h.orderWrites.filter((w) => w.op === 'update' || w.op === 'batch');
    assert.ok(tagged.length >= 1);
    assert.ok(tagged.every((w) => w.via === 'applyOrderChange'));
  });
});

describe('append-only ledgers', () => {
  test('the source never updates or deletes order_transitions or order_changes', () => {
    const text = readFileSync(new URL('../src/transitions.ts', import.meta.url), 'utf8');
    assert.equal(/op: 'update'[\s\S]{0,80}table: 'order_(transitions|changes)'/.test(text), false);
    assert.equal(/op: 'delete'[\s\S]{0,80}table: 'order_(transitions|changes)'/.test(text), false);
    assert.equal(/table: 'order_(transitions|changes)'[\s\S]{0,80}op: 'update'/.test(text), false);
  });
});

describe('initial change repair', () => {
  test('ensureInitialChange inserts once when the ledger row is missing', async () => {
    const h = harness();
    const order = await h.seed('orders', {
      state: 'open',
      payment_state: 'authorized',
      fulfillment_state: 'unfulfilled',
      return_state: 'none',
    });
    assert.equal(h.count('order_changes'), 0);
    await ensureInitialChange(h.sdk, order.id, '2030-01-01T00:00:00.000Z', 'system');
    assert.equal(h.count('order_changes'), 1);
    await ensureInitialChange(h.sdk, order.id, '2030-01-01T00:00:00.000Z', 'system');
    assert.equal(h.count('order_changes'), 1);
  });
});
