import assert from 'node:assert/strict';
import test from 'node:test';
import { createDatabaseQueue } from '../../src/providers/queue.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

const scope = { tenant: 't1', store: 's1' };

test('queue reserve hides then returns after visibility; dedupe works', async (t) => {
  let now = Date.parse('2026-01-01T00:00:00.000Z');
  const store = await openSqliteStore(t);
  const queue = createDatabaseQueue({ store, clock: () => new Date(now) });
  const first = await queue.enqueue({ queue: 'jobs', payload: { n: 1 }, scope, dedupe_key: 'k1' });
  const dup = await queue.enqueue({ queue: 'jobs', payload: { n: 2 }, scope, dedupe_key: 'k1' });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.message_id, first.message_id);
  const reserved = await queue.reserve({ queue: 'jobs', scope, max: 1, visibility_seconds: 10 });
  assert.equal(reserved.length, 1);
  assert.equal(reserved[0].attempt, 1);
  assert.equal((await queue.reserve({ queue: 'jobs', scope, max: 1 })).length, 0);
  now += 11_000;
  const again = await queue.reserve({ queue: 'jobs', scope, max: 1, visibility_seconds: 10 });
  assert.equal(again[0].attempt, 2);
  assert.equal((await queue.acknowledge({ message_id: again[0].message_id, scope })).acknowledged, true);
});

test('payload over 256 KiB fails', async (t) => {
  const store = await openSqliteStore(t);
  const queue = createDatabaseQueue({ store });
  await assert.rejects(
    () => queue.enqueue({ queue: 'jobs', payload: { text: 'x'.repeat(300_000) }, scope }),
    (e) => e.code === 'payload_too_large',
  );
});

test('postgres concurrent reservers never share a message', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const queue = createDatabaseQueue({ store });
  for (let i = 0; i < 100; i += 1) await queue.enqueue({ queue: 'jobs', payload: { i }, scope });
  const got = await Promise.all(
    Array.from({ length: 20 }, () => queue.reserve({ queue: 'jobs', scope, max: 10, visibility_seconds: 30 })),
  );
  const ids = got.flat().map((m) => m.message_id);
  assert.equal(ids.length, new Set(ids).size);
  assert.equal(ids.length, 100);
});
