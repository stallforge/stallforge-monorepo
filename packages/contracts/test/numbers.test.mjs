import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DataError } from '../src/data-api/reference-store.mjs';
import { createReferenceNumbers, formatNumber, SERIES_NAME } from '../src/numbers/reference-series.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = { tenant: 't1', store: 's1' };
const B = { tenant: 't1', store: 's2' };
const OTHER = { tenant: 't2', store: 's9' };

const series = (extra = {}) => ({
  name: 'invoice',
  prefix: 'INV-',
  include_year: true,
  pad_width: 6,
  start: 1,
  scope_level: 'store',
  ...extra,
});
const doc = (id, type = 'order') => ({ series: 'invoice', document_type: type, document_id: id });
const fails = (fn, code, check) =>
  assert.throws(fn, (error) => {
    assert.ok(error instanceof DataError, `not a DataError: ${error}`);
    assert.equal(error.code, code, error.message);
    if (check) check(error);
    return true;
  });
const fixedClock = (iso = '2026-06-15T12:00:00Z') => {
  let at = new Date(iso);
  const now = () => at;
  now.set = (next) => {
    at = new Date(next);
  };
  return now;
};

test('formatNumber joins prefix, year and padded value', () => {
  assert.equal(formatNumber({ prefix: 'INV-', include_year: true, pad_width: 6 }, '2026', 42), 'INV-2026-000042');
  assert.equal(formatNumber({ include_year: false, pad_width: 6 }, '2026', 42), '000042');
  assert.equal(formatNumber({ prefix: 'A', include_year: false, pad_width: 2 }, '2026', 12345), 'A12345');
  assert.equal(formatNumber({ include_year: true, pad_width: 1 }, '2026', 7), '2026-7');
});

test('the first allocation returns the start value and the next one the following value', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series({ start: 42 }));
  const first = numbers.allocate(A, doc('o1'));
  assert.deepEqual([first.series, first.number, first.value, first.created], ['invoice', 'INV-2026-000042', 42, true]);
  assert.match(first.issued_at, /^2026-06-15T12:00:00\.000Z$/);
  const second = numbers.allocate(A, doc('o2'));
  assert.deepEqual([second.number, second.value, second.created], ['INV-2026-000043', 43, true]);
});

test('the same document gets the same number with created false until that number is voided', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series());
  const first = numbers.allocate(A, doc('o1'));
  const again = numbers.allocate(A, doc('o1'));
  assert.deepEqual([again.number, again.created, again.issued_at], [first.number, false, first.issued_at]);
  numbers.void(A, { series: 'invoice', number: first.number, reason: 'issued in error' });
  const fresh = numbers.allocate(A, doc('o1'));
  assert.notEqual(fresh.number, first.number);
  assert.equal(fresh.value, first.value + 1);
  assert.equal(fresh.created, true);
  const otherType = numbers.allocate(A, doc('o1', 'refund'));
  assert.equal(otherType.created, true);
});

test('a tenant series shares its counter across the stores of one tenant and a store series does not', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series({ name: 'shared', scope_level: 'tenant' }));
  const one = numbers.allocate(A, { series: 'shared', document_type: 'order', document_id: 'a' });
  const two = numbers.allocate(B, { series: 'shared', document_type: 'order', document_id: 'b' });
  assert.deepEqual([one.value, two.value], [1, 2]);
  fails(() => numbers.allocate(OTHER, { series: 'shared', document_type: 'order', document_id: 'c' }), 'not_found');

  numbers.define(A, series({ name: 'local' }));
  const local = { series: 'local', document_type: 'order' };
  assert.equal(numbers.allocate(A, { ...local, document_id: 'a' }).value, 1);
  fails(() => numbers.allocate(B, { ...local, document_id: 'b' }), 'not_found');
});

test('two series with one name in two stores are independent', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series());
  numbers.define(B, series({ start: 100 }));
  assert.equal(numbers.allocate(A, doc('o1')).value, 1);
  assert.equal(numbers.allocate(B, doc('o1')).value, 100);
  assert.equal(numbers.allocate(A, doc('o2')).value, 2);
  assert.equal(numbers.allocate(B, doc('o2')).value, 101);
});

test('a transaction that throws restores the counter and the issued rows', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series());
  numbers.allocate(A, doc('o1'));
  assert.throws(
    () =>
      numbers.transaction((inner) => {
        inner.allocate(A, doc('o2'));
        inner.allocate(A, doc('o3'));
        throw new Error('checkout failed');
      }),
    /checkout failed/,
  );
  assert.equal(numbers.issued(A, 'invoice').length, 1);
  assert.equal(numbers.allocate(A, doc('o2')).value, 2);
  const done = numbers.transaction((inner) => inner.allocate(A, doc('o3')));
  assert.equal(done.value, 3);
  assert.equal(numbers.issued(A, 'invoice').length, 3);
});

test('a transaction also undoes a series defined inside it, and an async transaction rolls back on a rejection', async () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  assert.throws(
    () =>
      numbers.transaction((inner) => {
        inner.define(A, series());
        inner.allocate(A, doc('o1'));
        throw new Error('stop');
      }),
    /stop/,
  );
  fails(() => numbers.allocate(A, doc('o1')), 'not_found');
  numbers.define(A, series());
  await assert.rejects(
    () =>
      numbers.transaction(async (inner) => {
        inner.allocate(A, doc('o1'));
        throw new Error('later');
      }),
    /later/,
  );
  assert.equal(numbers.issued(A, 'invoice').length, 0);
  assert.equal(numbers.allocate(A, doc('o1')).value, 1);
});

test('void records the time and reason, keeps the row, and a second void is a conflict', () => {
  const now = fixedClock();
  const numbers = createReferenceNumbers({ now });
  numbers.define(A, series());
  const issued = numbers.allocate(A, doc('o1'));
  now.set('2026-06-16T08:00:00Z');
  const voided = numbers.void(A, { series: 'invoice', number: issued.number, reason: 'wrong customer' });
  assert.deepEqual(voided, { voided: true, voided_at: '2026-06-16T08:00:00.000Z' });
  const rows = numbers.issued(A, 'invoice');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].number, issued.number);
  assert.equal(rows[0].void_reason, 'wrong customer');
  assert.equal(rows[0].voided_at, '2026-06-16T08:00:00.000Z');
  assert.equal(rows[0].document_id, 'o1');
  fails(() => numbers.void(A, { series: 'invoice', number: issued.number, reason: 'again' }), 'conflict');
  assert.equal(numbers.issued(A, 'invoice')[0].void_reason, 'wrong customer');
});

test('an unknown series or number is not_found and a number is never reused', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series());
  fails(() => numbers.allocate(A, { ...doc('o1'), series: 'nope' }), 'not_found');
  fails(() => numbers.void(A, { series: 'nope', number: 'x', reason: 'r' }), 'not_found');
  fails(() => numbers.void(A, { series: 'invoice', number: 'INV-2026-999999', reason: 'r' }), 'not_found');
  const seen = new Set();
  for (let n = 0; n < 30; n += 1) {
    const got = numbers.allocate(A, doc(`o${n}`));
    assert.ok(!seen.has(got.number));
    seen.add(got.number);
    if (n % 3 === 0) numbers.void(A, { series: 'invoice', number: got.number, reason: 'test' });
  }
  assert.equal(seen.size, 30);
  assert.equal(numbers.allocate(A, doc('o0')).value, 31);
});

test('the year comes from the configured time zone and the counter does not reset at a year change', () => {
  const now = fixedClock('2026-12-31T23:30:00Z');
  const auckland = createReferenceNumbers({ now, timeZone: 'Pacific/Auckland' });
  auckland.define(A, series());
  assert.equal(auckland.allocate(A, doc('o1')).number, 'INV-2027-000001');
  const utc = createReferenceNumbers({ now });
  utc.define(A, series());
  assert.equal(utc.allocate(A, doc('o1')).number, 'INV-2026-000001');
  now.set('2027-01-01T00:30:00Z');
  assert.equal(utc.allocate(A, doc('o2')).number, 'INV-2027-000002');
});

test('a definition and the inputs are checked', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  for (const bad of [
    series({ name: 'Bad Name' }),
    series({ name: '1abc' }),
    series({ pad_width: 0 }),
    series({ pad_width: 13 }),
    series({ pad_width: 2.5 }),
    series({ start: 0 }),
    series({ start: 1.5 }),
    series({ scope_level: 'global' }),
    series({ prefix: 'x'.repeat(21) }),
    series({ prefix: 'a b' }),
    series({ include_year: 'yes' }),
  ])
    fails(
      () => numbers.define(A, bad),
      'bad_input',
      (error) => assert.equal(error.details.reason, 'bad_series'),
    );
  numbers.define(A, series());
  fails(() => numbers.define(A, series()), 'conflict');
  for (const input of [
    { series: 'invoice', document_type: '', document_id: 'a' },
    { series: 'invoice', document_type: 'order', document_id: '' },
    { series: 'invoice', document_type: 'order', document_id: 'x'.repeat(201) },
    { series: 'invoice', document_type: 5, document_id: 'a' },
  ])
    fails(() => numbers.allocate(A, input), 'bad_input');
  fails(() => numbers.void(A, { series: 'invoice', number: 'x', reason: '' }), 'bad_input');
  fails(() => numbers.allocate({ tenant: '', store: 's' }, doc('a')), 'internal_error');
  assert.ok(SERIES_NAME.test('invoice_2'));
  assert.ok(!SERIES_NAME.test('Invoice'));
});

test('the returned values are copies and the specification and type declaration exist', () => {
  const numbers = createReferenceNumbers({ now: fixedClock() });
  numbers.define(A, series());
  numbers.allocate(A, doc('o1'));
  numbers.issued(A, 'invoice')[0].number = 'tampered';
  assert.equal(numbers.issued(A, 'invoice')[0].number, 'INV-2026-000001');
  const spec = fs.readFileSync(path.join(root, 'specs/numbers.md'), 'utf8');
  for (const word of ['pad_width', 'scope_level', 'void', 'never reused', 'conflict', 'not_found', 'transaction'])
    assert.ok(spec.includes(word), word);
  const types = fs.readFileSync(path.join(root, 'types/numbers.d.ts'), 'utf8');
  for (const word of ['SeriesDefinition', 'AllocateInput', 'AllocateResult', 'VoidInput', 'VoidResult'])
    assert.ok(types.includes(word), word);
});
