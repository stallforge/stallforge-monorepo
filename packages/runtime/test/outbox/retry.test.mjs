import assert from 'node:assert/strict';
import test from 'node:test';
import { silentLogger } from '../../src/obs/log.mjs';
import { backoffMs, createOutbox } from '../../src/outbox/outbox.mjs';
import { createRelay } from '../../src/outbox/relay.mjs';
import { openSqliteStore } from './helpers.mjs';

const scope = { tenant: 'tenant-a', store: 'store-a' };

test('backoffMs doubles until the cap', () => {
  assert.equal(backoffMs(1), 2000);
  assert.equal(backoffMs(2), 4000);
  assert.equal(backoffMs(20), 600_000);
});

test('failures retry with backoff then park as dead; requeue resumes later versions', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = () => new Date(now);
  const store = await openSqliteStore(t);
  const outbox = createOutbox({
    store,
    clock,
    options: { maxAttempts: 3, baseBackoffMs: 1000, maxBackoffMs: 10_000, leaseMs: 1000 },
  });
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

  let _fails = 0;
  const events = {
    deliver: async () => {
      _fails += 1;
      return { delivered: [], failed: [{ plugin: 'watcher', code: 'handler_failed' }] };
    },
  };
  const relay = createRelay({
    store,
    outbox,
    events,
    runnerId: 'r1',
    log: silentLogger,
    clock,
    scopes: async () => [scope],
  });

  for (let i = 0; i < 3; i += 1) {
    await relay.tick();
    now += 60_000;
  }
  const counts = await outbox.counts(scope);
  assert.equal(counts.dead, 1);
  assert.equal(counts.pending, 1);
  const blocked = await outbox.claim(scope, 'r2');
  assert.equal(blocked.length, 0);

  await outbox.requeue(scope, (await store.all('SELECT id FROM event_outbox WHERE status = ?', ['dead']))[0].id);
  events.deliver = async () => ({ delivered: ['watcher'], failed: [] });
  const flow = [];
  events.deliver = async (envelope) => {
    flow.push(envelope.payload.v);
    return { delivered: ['watcher'], failed: [] };
  };
  await relay.tick();
  await relay.tick();
  assert.deepEqual(flow, [1, 2]);
});

test('completion failure retries without raising attempts or calling fail', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = () => new Date(now);
  const store = await openSqliteStore(t);
  const base = createOutbox({
    store,
    clock,
    options: { maxAttempts: 5, baseBackoffMs: 1000, leaseMs: 500 },
  });
  let completeCalls = 0;
  let failCalls = 0;
  const outbox = {
    ...base,
    complete: async (scopeArg, id, runnerId) => {
      completeCalls += 1;
      if (completeCalls === 1) {
        const error = /** @type {Error & { code?: string }} */ (new Error('complete boom'));
        error.code = 'store_busy';
        throw error;
      }
      return base.complete(scopeArg, id, runnerId);
    },
    fail: async (scopeArg, row, code, runnerId) => {
      failCalls += 1;
      return base.fail(scopeArg, row, code, runnerId);
    },
  };
  const id = await outbox.append(null, {
    name: 'payment.status_changed',
    payload: { n: 1 },
    source: 'core',
    scope,
  });
  let watcherHits = 0;
  const events = {
    deliver: async (_envelope, { skip }) => {
      if (skip.has('watcher')) return { delivered: [], failed: [] };
      watcherHits += 1;
      return { delivered: ['watcher'], failed: [] };
    },
  };
  const warnings = [];
  const relay = createRelay({
    store,
    outbox,
    events,
    runnerId: 'r1',
    log: { warn: (code, details) => warnings.push({ code, details }) },
    clock,
    scopes: async () => [scope],
  });

  const first = await relay.tick();
  assert.equal(first.completion_retry, 1);
  assert.equal(failCalls, 0);
  const mid = await store.get('SELECT status, attempts FROM event_outbox WHERE id = ?', [id]);
  assert.equal(mid.status, 'pending');
  assert.equal(Number(mid.attempts), 0);
  assert.ok(warnings.some((entry) => entry.code === 'outbox_complete_failed'));

  now += 60_000;
  const second = await relay.tick();
  assert.equal(second.done, 1);
  assert.equal(watcherHits, 1);
  assert.equal(failCalls, 0);
  const done = await store.get('SELECT status FROM event_outbox WHERE id = ?', [id]);
  assert.equal(done.status, 'done');
});

test('stale runners cannot complete or fail a reclaimed row', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = () => new Date(now);
  const store = await openSqliteStore(t);
  const outbox = createOutbox({
    store,
    clock,
    options: { leaseMs: 1000, maxAttempts: 5, baseBackoffMs: 1000 },
  });
  const id = await outbox.append(null, {
    name: 'payment.status_changed',
    payload: { n: 1 },
    source: 'core',
    scope,
  });
  const [first] = await outbox.claim(scope, 'runner-one');
  assert.equal(first.id, id);

  now += 2000;
  const [second] = await outbox.claim(scope, 'runner-two');
  assert.equal(second.id, id);
  assert.equal(second.claimed_by, 'runner-two');

  await outbox.complete(scope, id, 'runner-one');
  const afterStaleComplete = await store.get('SELECT status, attempts, claimed_by FROM event_outbox WHERE id = ?', [
    id,
  ]);
  assert.equal(afterStaleComplete.status, 'pending');
  assert.equal(afterStaleComplete.claimed_by, 'runner-two');
  assert.equal(Number(afterStaleComplete.attempts), 0);

  const lost = await outbox.fail(scope, first, 'handler_failed', 'runner-one');
  assert.equal(lost.lost, true);
  assert.equal(lost.dead, false);
  const afterStaleFail = await store.get('SELECT status, attempts, claimed_by FROM event_outbox WHERE id = ?', [id]);
  assert.equal(afterStaleFail.status, 'pending');
  assert.equal(afterStaleFail.claimed_by, 'runner-two');
  assert.equal(Number(afterStaleFail.attempts), 0);

  // Owner whose lease expired without a reclaim can still complete.
  now += 2000;
  const [expired] = await outbox.claim(scope, 'runner-three');
  assert.equal(expired.claimed_by, 'runner-three');
  now += 2000;
  await outbox.complete(scope, id, 'runner-three');
  assert.equal((await store.get('SELECT status FROM event_outbox WHERE id = ?', [id])).status, 'done');
});

test('remember is per subscriber and conflict-safe', async (t) => {
  const store = await openSqliteStore(t);
  const outbox = createOutbox({ store });
  const id = await outbox.append(null, {
    name: 'payment.status_changed',
    payload: {},
    source: 'core',
    scope,
  });
  const events = {
    deliver: async () => ({ delivered: ['a', 'b'], failed: [] }),
  };
  const relay = createRelay({
    store,
    outbox,
    events,
    runnerId: 'r1',
    log: silentLogger,
    scopes: async () => [scope],
  });
  await relay.tick();
  const rows = await store.all('SELECT subscriber FROM processed_events WHERE event_id = ? ORDER BY subscriber', [id]);
  assert.deepEqual(
    rows.map((row) => row.subscriber),
    ['a', 'b'],
  );

  // Second delivery path with one already remembered should insert only the new one.
  await store.run(
    "UPDATE event_outbox SET status = 'pending', done_at = NULL, claimed_by = NULL, claimed_until = NULL WHERE id = ?",
    [id],
  );
  events.deliver = async (_envelope, { skip: known }) => {
    assert.ok(known.has('a'));
    assert.ok(known.has('b'));
    return { delivered: ['a', 'c'], failed: [] };
  };
  await relay.tick();
  const again = await store.all('SELECT subscriber FROM processed_events WHERE event_id = ? ORDER BY subscriber', [id]);
  assert.deepEqual(
    again.map((row) => row.subscriber),
    ['a', 'b', 'c'],
  );
});

test('dead lower versions block newer claims and count as blocked', async (t) => {
  const store = await openSqliteStore(t);
  const outbox = createOutbox({ store, options: { maxAttempts: 1, baseBackoffMs: 1, leaseMs: 1000 } });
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
  const warnings = [];
  const relay = createRelay({
    store,
    outbox,
    events: {
      deliver: async () => ({ delivered: [], failed: [{ plugin: 'w', code: 'handler_failed' }] }),
    },
    runnerId: 'r1',
    log: { warn: (code, details) => warnings.push({ code, details }) },
    scopes: async () => [scope],
  });
  await relay.tick();
  const counts = await outbox.counts(scope);
  assert.equal(counts.dead, 1);
  assert.equal(counts.pending, 1);
  assert.equal(counts.blocked, 1);
  assert.equal((await outbox.claim(scope, 'r2')).length, 0);
  await relay.tick();
  assert.ok(warnings.some((entry) => entry.code === 'outbox_entity_blocked'));
});

test('per-subscriber dedupe skips already successful subscribers on retry', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const clock = () => new Date(now);
  const store = await openSqliteStore(t);
  const outbox = createOutbox({
    store,
    clock,
    options: { maxAttempts: 5, baseBackoffMs: 1000, leaseMs: 500 },
  });
  await outbox.append(null, {
    name: 'payment.status_changed',
    payload: { n: 1 },
    source: 'core',
    scope,
  });
  const hits = { a: 0, b: 0 };
  let failB = true;
  const events = {
    deliver: async (_envelope, { skip }) => {
      const delivered = [];
      const failed = [];
      if (!skip.has('a')) {
        hits.a += 1;
        delivered.push('a');
      }
      if (!skip.has('b')) {
        hits.b += 1;
        if (failB) failed.push({ plugin: 'b', code: 'handler_failed' });
        else delivered.push('b');
      }
      return { delivered, failed };
    },
  };
  const relay = createRelay({
    store,
    outbox,
    events,
    runnerId: 'r1',
    log: silentLogger,
    clock,
    scopes: async () => [scope],
  });
  await relay.tick();
  failB = false;
  now += 60_000;
  await relay.tick();
  assert.equal(hits.a, 1);
  assert.equal(hits.b, 2);
});

test('concurrent relay.tick() calls serialize so callers wait for in-flight delivery to finish', async (t) => {
  const store = await openSqliteStore(t);
  const outbox = createOutbox({ store });
  await outbox.append(null, {
    name: 'payment.status_changed',
    payload: { n: 1 },
    source: 'core',
    scope,
  });

  let delivered = false;
  let markStarted;
  let releaseDelivery;
  const deliveryStarted = new Promise((resolve) => {
    markStarted = resolve;
  });
  const relay = createRelay({
    store,
    outbox,
    events: {
      deliver: async () => {
        markStarted();
        await new Promise((done) => {
          releaseDelivery = done;
        });
        delivered = true;
        return { delivered: ['w'], failed: [] };
      },
    },
    runnerId: 'r1',
    log: silentLogger,
    scopes: async () => [scope],
  });

  const first = relay.tick();
  await deliveryStarted;
  const second = relay.tick();
  let secondResolvedEarly = false;
  void second.then(() => {
    secondResolvedEarly = true;
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(secondResolvedEarly, false, 'second tick must wait for the in-flight tick to finish');
  assert.equal(delivered, false);
  releaseDelivery();
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(delivered, true);
  assert.equal(firstResult.done, 1);
  assert.equal(secondResult.claimed, 0);
});
