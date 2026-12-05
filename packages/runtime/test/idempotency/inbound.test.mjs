import assert from 'node:assert/strict';
import test from 'node:test';
import { createInboundEvents } from '../../src/idempotency/inbound.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from './helpers.mjs';

test('inbound once returns first only once per scope and source', async (t) => {
  const store = await openSqliteStore(t);
  let now = Date.UTC(2026, 0, 1);
  const events = createInboundEvents({
    store,
    scope: () => ({ tenant: 't1', store: 's1' }),
    clock: () => new Date(now),
  });
  assert.deepEqual(await events.once('stripe', 'e1'), { first: true });
  assert.deepEqual(await events.once('stripe', 'e1'), { first: false });
  assert.deepEqual(await events.once('paypal', 'e1'), { first: true });
  const other = createInboundEvents({
    store,
    scope: () => ({ tenant: 't2', store: 's1' }),
    clock: () => new Date(now),
  });
  assert.deepEqual(await other.once('stripe', 'e1'), { first: true });
  now += 10_000;
  assert.equal(await events.purge(5_000), 3);
});

test('postgres concurrent once gives one first', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const events = createInboundEvents({ store, scope: () => ({ tenant: 't1', store: 's1' }) });
  const got = await Promise.all(Array.from({ length: 20 }, () => events.once('stripe', 'race')));
  assert.equal(got.filter((r) => r.first).length, 1);
});
