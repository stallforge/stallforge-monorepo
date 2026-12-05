import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { openPostgresStore, skipPg } from './helpers.mjs';

test('postgres ten parallel begins leave one winner', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const idem = createIdempotency({ store, scope: () => ({ tenant: 't1', store: 's1' }) });
  const base = { key: 'race', method: 'POST', route: '/api/x', actor: { id: 'a' }, bodyHash: 'h' };
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => idem.begin(base)));
  const winners = results.filter((r) => r.status === 'fulfilled' && typeof r.value.complete === 'function');
  assert.equal(winners.length, 1);
  await winners[0].value.complete({ status: 200, body: { ok: true } });
});
