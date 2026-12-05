import assert from 'node:assert/strict';
import test from 'node:test';
import { dataBackendCases } from '#contracts/src/data-api/conformance-cases.mjs';
import { openPgBackend, skipPg } from '../data/pg-harness.mjs';

async function foreignLeak(h) {
  const a = await h.backend.execute(h.A, 'shop', 'list', { table: 'payments', limit: 100 });
  const b = await h.backend.execute(h.B, 'shop', 'list', { table: 'payments', limit: 100 });
  const aIds = new Set(a.items.map((row) => row.id));
  return b.items.filter((row) => aIds.has(row.id)).length;
}

test('shared data cases on two scopes leak zero rows', { skip: skipPg }, async (t) => {
  const selected = dataBackendCases.filter((c) =>
    [
      'insert returns the host columns, hides the scope and stores a copy',
      'two scopes never see each other and the same unique key can exist in both',
      'adjust under two scopes changes only its own row',
      'get, not found and field selection',
      'a batch applies in order, is all or nothing, reports the failing index and checks preconditions first',
      'list pages through every row once in creation order',
      'update needs the stored version, bumps it and keeps keys unique',
      'delete with and without an expected version',
    ].includes(c.id),
  );
  for (const { id, run } of selected) {
    const h = await openPgBackend(t);
    await run(h);
    assert.equal(await foreignLeak(h), 0, id);
  }
});
