import assert from 'node:assert/strict';
import test from 'node:test';
import { createJobTicks } from '../../src/providers/job-ticks.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../outbox/helpers.mjs';

test('sqlite claim is always true', async (t) => {
  const store = await openSqliteStore(t);
  const ticks = createJobTicks({ store, runnerId: 'r1' });
  assert.equal(await ticks.claim({ job: 'p|j', schedule: { every_ms: 1000 }, dueAt: Date.now() }), true);
});

test('postgres claim is once per tick', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const a = createJobTicks({ store, runnerId: 'a' });
  const b = createJobTicks({ store, runnerId: 'b' });
  const dueAt = Date.parse('2026-01-01T00:00:00.000Z');
  assert.equal(await a.claim({ job: 'p|j', schedule: { every_ms: 1000 }, dueAt }), true);
  assert.equal(await b.claim({ job: 'p|j', schedule: { every_ms: 1000 }, dueAt }), false);
});
