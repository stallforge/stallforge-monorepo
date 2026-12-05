import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createNumbers } from '../../src/numbers/series.mjs';
import { openPostgresStore, skipPg } from '../idempotency/helpers.mjs';

const scope = { tenant: 't1', store: 's1' };

test('module text has no delete of number_issued and only void updates', () => {
  const text = fs.readFileSync(new URL('../../src/numbers/series.mjs', import.meta.url), 'utf8');
  assert.equal(/DELETE\s+FROM\s+number_issued/i.test(text), false);
  const updates = [...text.matchAll(/UPDATE\s+number_issued\s+SET\s+([^W]+)/gi)].map((m) => m[1]);
  assert.equal(updates.length, 1);
  assert.match(updates[0], /voided_at/);
});

test('postgres trigger refuses delete and non-void updates', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const numbers = createNumbers({ store });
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
  const issued = await numbers.allocateStandalone(scope, {
    series: 'ord',
    document_type: 'order',
    document_id: 'd1',
  });
  await assert.rejects(
    () => store.run('DELETE FROM number_issued'),
    (e) => e !== null,
  );
  await assert.rejects(
    () => store.run('UPDATE number_issued SET seq = seq + 1 WHERE seq = ?', [issued.value]),
    (e) => e !== null,
  );
  await numbers.voidStandalone(scope, { series: 'ord', number: issued.number, reason: 'cancel' });
  await assert.rejects(
    () => numbers.voidStandalone(scope, { series: 'ord', number: issued.number, reason: 'again' }),
    (e) => e.code === 'conflict',
  );
});
