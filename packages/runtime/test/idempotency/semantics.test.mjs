import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdempotency, STALE_MS, TTL_MS } from '../../src/idempotency/store.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from './helpers.mjs';

const scope = { tenant: 't1', store: 's1' };
const base = { key: 'k', method: 'POST', route: '/api/x', actor: { id: 'a1' }, bodyHash: 'h1' };

async function withClock(store) {
  let now = Date.UTC(2026, 0, 1);
  const clock = () => new Date(now);
  const idem = createIdempotency({ store, scope: () => scope, clock });
  return {
    idem,
    advance: (ms) => {
      now += ms;
    },
  };
}

test('replay keeps status and body; set-cookie is dropped; 500 releases', async (t) => {
  const store = await openSqliteStore(t);
  const { idem } = await withClock(store);
  const held = await idem.begin(base);
  await held.complete({
    status: 201,
    headers: { 'content-type': 'application/json', 'set-cookie': 'a=1', location: '/x' },
    body: { ok: true },
  });
  const again = await idem.begin(base);
  assert.equal(again.replay.status, 201);
  assert.equal(again.replay.headers['set-cookie'], undefined);
  assert.equal(again.replay.headers.location, '/x');
  assert.deepEqual(again.replay.body, { ok: true });

  const fail = await idem.begin({ ...base, key: 'fail' });
  await fail.release();
  const next = await idem.begin({ ...base, key: 'fail' });
  assert.equal(typeof next.complete, 'function');
});

test('different body same key is reuse in flight and after complete', async (t) => {
  const store = await openSqliteStore(t);
  const { idem } = await withClock(store);
  const held = await idem.begin(base);
  await assert.rejects(
    () => idem.begin({ ...base, bodyHash: 'other' }),
    (e) => e.code === 'idempotency_key_reuse',
  );
  await held.complete({ status: 200, body: { a: 1 } });
  await assert.rejects(
    () => idem.begin({ ...base, bodyHash: 'other' }),
    (e) => e.code === 'idempotency_key_reuse',
  );
});

test('stale in-flight and expired completed keys are reusable; purge cleans', async (t) => {
  const store = await openSqliteStore(t);
  const { idem, advance } = await withClock(store);
  await idem.begin(base);
  await assert.rejects(
    () => idem.begin(base),
    (e) => e.code === 'idempotency_in_flight',
  );
  advance(STALE_MS + 1);
  const again = await idem.begin(base);
  assert.equal(typeof again.complete, 'function');
  await again.complete({ status: 200, body: { a: 1 } });
  advance(TTL_MS + 1);
  const third = await idem.begin(base);
  assert.equal(typeof third.complete, 'function');
  await third.complete({ status: 200, body: { a: 2 } });
  advance(TTL_MS + 1);
  assert.ok((await idem.purge(scope)) >= 1);
});

test('same key in another scope is separate', async (t) => {
  const store = await openSqliteStore(t);
  const a = createIdempotency({ store, scope: () => ({ tenant: 't1', store: 's1' }) });
  const b = createIdempotency({ store, scope: () => ({ tenant: 't2', store: 's1' }) });
  const held = await a.begin(base);
  await held.complete({ status: 200, body: { a: 1 } });
  const other = await b.begin(base);
  assert.equal(typeof other.complete, 'function');
});

test('postgres concurrent begin gives one proceed', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const idem = createIdempotency({ store, scope: () => scope });
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => idem.begin(base)));
  const ok = results.filter((r) => r.status === 'fulfilled' && typeof r.value.complete === 'function');
  const blocked = results.filter((r) => r.status === 'rejected' && r.reason?.code === 'idempotency_in_flight');
  assert.equal(ok.length, 1);
  assert.equal(blocked.length, 9);
  await ok[0].value.complete({ status: 200, body: { ok: true } });
  const replay = await idem.begin(base);
  assert.equal(replay.replay.body.ok, true);
});

test('a keep window keeps a completed row after the replay window without replaying it', async (t) => {
  const store = await openSqliteStore(t);
  let now = Date.UTC(2026, 0, 1);
  const clock = () => new Date(now);
  const idem = createIdempotency({ store, scope: () => scope, clock, keepMs: 7 * TTL_MS });
  const rows = () => store.all('SELECT idem_key FROM idempotency_keys');
  const held = await idem.begin(base);
  await held.complete({ status: 201, body: { ok: true } });

  now += 2 * TTL_MS;
  assert.equal(await idem.purge(scope), 0, 'two days after completion the row is still kept');
  assert.equal((await rows()).length, 1);
  const again = await idem.begin(base);
  assert.equal(again.replay, undefined, 'the 24 hour replay window has passed, so the call proceeds');
  await again.complete({ status: 201, body: { ok: true } });

  now += 8 * TTL_MS;
  assert.equal(await idem.purge(scope), 1, 'eight days after completion the row is deleted');
  assert.equal((await rows()).length, 0);
});
