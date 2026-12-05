import assert from 'node:assert/strict';
import test from 'node:test';
import { advisoryKey, createLeaseLocks, txLock } from '../../src/providers/lock.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

test('advisoryKey is stable and signed 64-bit', () => {
  assert.equal(advisoryKey('a'), advisoryKey('a'));
  assert.notEqual(advisoryKey('a'), advisoryKey('b'));
  const n = BigInt(advisoryKey('x'));
  assert.ok(n >= -(2n ** 63n) && n < 2n ** 63n);
});

test('lease locks expire and refuse stale tokens', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const store = await openSqliteStore(t);
  const locks = createLeaseLocks({ store, clock: () => new Date(now) });
  const first = await locks.acquire({ name: 'n', owner: 'a', ttl_seconds: 10 });
  assert.equal(first.acquired, true);
  assert.equal((await locks.acquire({ name: 'n', owner: 'b', ttl_seconds: 10 })).acquired, false);
  now += 11_000;
  const second = await locks.acquire({ name: 'n', owner: 'b', ttl_seconds: 10 });
  assert.equal(second.acquired, true);
  assert.equal((await locks.release({ name: 'n', token: first.token })).released, false);
  assert.equal((await locks.extend({ name: 'n', token: 'nope', ttl_seconds: 10 })).extended, false);
});

test('txLock is a no-op on sqlite', async (t) => {
  const store = await openSqliteStore(t);
  await store.transaction(async (tx) => {
    await txLock(tx, store.kind, 'demo');
  });
});

test('postgres concurrent acquires give one winner', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const locks = createLeaseLocks({ store });
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => locks.acquire({ name: 'race', owner: `o${i}`, ttl_seconds: 30 })),
  );
  assert.equal(results.filter((r) => r.acquired).length, 1);
});
