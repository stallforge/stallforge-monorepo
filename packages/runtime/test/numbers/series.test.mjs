import assert from 'node:assert/strict';
import test from 'node:test';
import { createReferenceNumbers } from '#contracts/src/numbers/reference-series.mjs';
import { createNumbers, yearIn } from '../../src/numbers/series.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from '../idempotency/helpers.mjs';

const scope = { tenant: 't1', store: 's1' };

async function compare(t, open) {
  const now = Date.UTC(2026, 11, 31, 23, 30, 0);
  const clock = () => new Date(now);
  const ref = createReferenceNumbers({ now: clock, timeZone: 'UTC' });
  const store = await open(t);
  const numbers = createNumbers({ store, timeZone: () => 'UTC', clock });
  const def = {
    name: 'invoice',
    prefix: 'INV-',
    include_year: true,
    pad_width: 4,
    start: 1,
    scope_level: 'store',
  };
  ref.define(scope, def);
  await numbers.transaction(scope, (tx) => numbers.define(tx, scope, def));
  const a1 = ref.allocate(scope, { series: 'invoice', document_type: 'order', document_id: 'd1' });
  const b1 = await numbers.allocateStandalone(scope, { series: 'invoice', document_type: 'order', document_id: 'd1' });
  assert.equal(b1.number, a1.number);
  assert.equal(b1.value, a1.value);
  assert.equal(b1.created, a1.created);
  const a2 = ref.allocate(scope, { series: 'invoice', document_type: 'order', document_id: 'd1' });
  const b2 = await numbers.allocateStandalone(scope, { series: 'invoice', document_type: 'order', document_id: 'd1' });
  assert.equal(b2.created, false);
  assert.equal(b2.number, a2.number);
  ref.void(scope, { series: 'invoice', number: a1.number, reason: 'cancel' });
  await numbers.voidStandalone(scope, { series: 'invoice', number: b1.number, reason: 'cancel' });
  const a3 = ref.allocate(scope, { series: 'invoice', document_type: 'order', document_id: 'd1' });
  const b3 = await numbers.allocateStandalone(scope, { series: 'invoice', document_type: 'order', document_id: 'd1' });
  assert.equal(b3.number, a3.number);
  assert.equal(b3.created, true);
  assert.throws(
    () => ref.void(scope, { series: 'invoice', number: a1.number, reason: 'again' }),
    (e) => e.code === 'conflict',
  );
  await assert.rejects(
    () => numbers.voidStandalone(scope, { series: 'invoice', number: b1.number, reason: 'again' }),
    (e) => e.code === 'conflict',
  );
  await assert.rejects(
    () => numbers.allocateStandalone(scope, { series: 'missing', document_type: 'order', document_id: 'x' }),
    (e) => e.code === 'not_found',
  );
}

test('sqlite matches reference series', async (t) => {
  await compare(t, openSqliteStore);
});

test('postgres matches reference series', { skip: skipPg }, async (t) => {
  await compare(t, openPostgresStore);
});

test('rollback consumes nothing', async (t) => {
  const store = await openSqliteStore(t);
  const numbers = createNumbers({ store });
  await numbers.transaction(scope, (tx) =>
    numbers.define(tx, scope, {
      name: 'ord',
      prefix: '',
      include_year: false,
      pad_width: 3,
      start: 7,
      scope_level: 'store',
    }),
  );
  await assert.rejects(
    () =>
      numbers.transaction(scope, async (tx) => {
        await numbers.allocate(tx, scope, { series: 'ord', document_type: 'order', document_id: 'd1' });
        throw new Error('boom');
      }),
    /boom/,
  );
  const next = await numbers.allocateStandalone(scope, { series: 'ord', document_type: 'order', document_id: 'd1' });
  assert.equal(next.value, 7);
});

test('year follows time zone', () => {
  const at = new Date(Date.UTC(2026, 11, 31, 23, 30, 0));
  assert.equal(yearIn('Pacific/Auckland', at), 2027);
  assert.equal(yearIn('UTC', at), 2026);
});
