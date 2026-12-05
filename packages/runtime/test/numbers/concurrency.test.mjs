import assert from 'node:assert/strict';
import test from 'node:test';
import { createNumbers } from '../../src/numbers/series.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../idempotency/helpers.mjs';

const scope = { tenant: 't1', store: 's1' };

async function seed(numbers) {
  await numbers.transaction(scope, (tx) =>
    numbers.define(tx, scope, {
      name: 'ord',
      prefix: '',
      include_year: false,
      pad_width: 2,
      start: 1,
      scope_level: 'store',
    }),
  );
}

test('sqlite interleaved allocations are gapless 1..50', async (t) => {
  const store = await openSqliteStore(t);
  const numbers = createNumbers({ store });
  await seed(numbers);
  const got = [];
  for (let i = 0; i < 50; i += 1) {
    got.push(
      (
        await numbers.allocateStandalone(scope, {
          series: 'ord',
          document_type: 'order',
          document_id: `d${i}`,
        })
      ).value,
    );
  }
  assert.deepEqual(
    [...got].sort((a, b) => a - b),
    Array.from({ length: 50 }, (_, i) => i + 1),
  );
});

test('postgres concurrent allocations are gapless 1..50', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const numbers = createNumbers({ store });
  await seed(numbers);
  const values = [];
  for (let wave = 0; wave < 10; wave += 1) {
    const batch = await Promise.all(
      Array.from({ length: 5 }, (_, i) => {
        const n = wave * 5 + i;
        return numbers.allocateStandalone(scope, {
          series: 'ord',
          document_type: 'order',
          document_id: `d${n}`,
        });
      }),
    );
    values.push(...batch.map((row) => row.value));
  }
  assert.deepEqual(
    [...values].sort((a, b) => a - b),
    Array.from({ length: 50 }, (_, i) => i + 1),
  );
});
