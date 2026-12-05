import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvents } from '../../src/host/events.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { makeOutbox, makeRelay, openSqliteStore } from './helpers.mjs';

const scope = { tenant: 'tenant-a', store: 'store-a' };

test('versions of one entity deliver in order across ticks', async (t) => {
  const store = await openSqliteStore(t);
  const outbox = makeOutbox(store);
  const order = [];
  const events = createEvents({
    call: async (_plugin, _handler, input) => {
      order.push(input.payload.version);
    },
    manifestOf: () => ({ events: { subscribes: ['payment.status_changed'] }, slots: [{ slot: 'event-subscriber' }] }),
    isActive: () => true,
    claimants: () => ['watcher'],
    log: silentLogger,
  });
  // Force deliver targets via claimants path using catalogued event name on envelope.
  const original = events.deliver.bind(events);
  events.deliver = async (envelope) => {
    order.push(envelope.payload.v);
    return { delivered: ['watcher'], failed: [] };
  };
  const relay = makeRelay({ store, outbox, events, scopes: async () => [scope], batch: 50 });
  for (let v = 1; v <= 5; v += 1) {
    await outbox.append(null, {
      name: 'payment.status_changed',
      payload: { v },
      source: 'core',
      scope,
      entity: { type: 'pay', id: 'p1', version: v },
    });
  }
  for (let i = 0; i < 5; i += 1) await relay.tick();
  assert.deepEqual(order, [1, 2, 3, 4, 5]);
  void original;
});

test('a later version stays unclaimed while an earlier one is unfinished', async (t) => {
  const store = await openSqliteStore(t);
  const clock = Date.parse('2026-01-01T00:00:00.000Z');
  const outbox = makeOutbox(store, () => new Date(clock));
  await outbox.append(null, {
    name: 'payment.status_changed',
    payload: { v: 1 },
    source: 'core',
    scope,
    entity: { type: 'pay', id: 'p1', version: 1 },
  });
  await outbox.append(null, {
    name: 'payment.status_changed',
    payload: { v: 2 },
    source: 'core',
    scope,
    entity: { type: 'pay', id: 'p1', version: 2 },
  });
  const claimed = await outbox.claim(scope, 'r1', 50);
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].entity_version, 1);
  const again = await outbox.claim(scope, 'r2', 50);
  assert.equal(again.length, 0);
});

test('events of different entities do not block each other', async (t) => {
  const store = await openSqliteStore(t);
  const outbox = makeOutbox(store);
  await outbox.append(null, {
    name: 'payment.status_changed',
    payload: {},
    source: 'core',
    scope,
    entity: { type: 'pay', id: 'a', version: 1 },
  });
  await outbox.append(null, {
    name: 'payment.status_changed',
    payload: {},
    source: 'core',
    scope,
    entity: { type: 'pay', id: 'b', version: 1 },
  });
  const claimed = await outbox.claim(scope, 'r1', 50);
  assert.equal(claimed.length, 2);
});
