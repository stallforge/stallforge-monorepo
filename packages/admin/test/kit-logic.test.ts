import assert from 'node:assert/strict';
import test from 'node:test';
import { buildErrorSummary, fieldDomId } from '../src/kit/logic/error-summary.ts';
import { formatMoney, minorToDecimal, parseMoney } from '../src/kit/logic/money.ts';

test('parseMoney INR with grouping commas', () => {
  assert.deepEqual(parseMoney('1,234.50', 'INR'), { ok: true, minor: 123450 });
});

test('parseMoney leading decimal and indian grouping', () => {
  assert.deepEqual(parseMoney('.5', 'INR'), { ok: true, minor: 50 });
  assert.deepEqual(parseMoney('12,34,567.00', 'INR'), { ok: true, minor: 123456700 });
  assert.deepEqual(parseMoney('007.05', 'INR'), { ok: true, minor: 705 });
  assert.deepEqual(parseMoney('0', 'INR'), { ok: true, minor: 0 });
});

test('parseMoney JPY has zero fraction digits', () => {
  assert.deepEqual(parseMoney('1,234', 'JPY'), { ok: true, minor: 1234 });
  assert.deepEqual(parseMoney('1.5', 'JPY'), { ok: false, reason: 'too_many_decimals' });
});

test('parseMoney KWD has three fraction digits', () => {
  assert.deepEqual(parseMoney('1.234', 'KWD'), { ok: true, minor: 1234 });
  assert.deepEqual(parseMoney('1.2345', 'KWD'), { ok: false, reason: 'too_many_decimals' });
});

test('parseMoney rejects bad input', () => {
  assert.deepEqual(parseMoney('12a', 'INR'), { ok: false, reason: 'not_a_number' });
  assert.deepEqual(parseMoney('1.2.3', 'INR'), { ok: false, reason: 'too_many_points' });
  assert.deepEqual(parseMoney('', 'INR'), { ok: false, reason: 'empty' });
  assert.deepEqual(parseMoney('.', 'INR'), { ok: false, reason: 'not_a_number' });
  assert.deepEqual(parseMoney('1', 'XXXX'), { ok: false, reason: 'unknown_currency' });
});

test('parseMoney refuses values over MAX_SAFE_INTEGER minor units', () => {
  assert.deepEqual(parseMoney('90071992547409.91', 'INR'), { ok: true, minor: 9007199254740991 });
  assert.deepEqual(parseMoney('90071992547409.92', 'INR'), { ok: false, reason: 'too_large' });
});

test('minorToDecimal shifts as text', () => {
  assert.equal(minorToDecimal(5, 2), '0.05');
  assert.equal(minorToDecimal(-123, 3), '-0.123');
  assert.equal(minorToDecimal(7, 0), '7');
});

test('formatMoney uses en-IN and symbol by default', () => {
  assert.equal(formatMoney(123450, 'INR'), '₹1,234.50');
  assert.match(formatMoney(123450, 'INR', { display: 'code' }), /^INR/);
});

test('buildErrorSummary orders by labels, groups list rows, drops duplicates', () => {
  const entries = buildErrorSummary(
    [
      { field: 'items.2.name', message: 'Required' },
      { field: 'email', message: 'Invalid' },
      { field: 'items.0.name', message: 'Required' },
      { field: 'email', message: 'Invalid' },
      { field: 'zzz', message: 'Unknown' },
    ],
    { email: 'Email', items: 'Items' },
  );
  assert.deepEqual(
    entries.map((e) => ({ id: e.id, label: e.label, message: e.message, row: e.row })),
    [
      { id: fieldDomId('email'), label: 'Email', message: 'Invalid', row: undefined },
      { id: fieldDomId('items.0.name'), label: 'Items', message: 'Required', row: 1 },
      { id: fieldDomId('items.2.name'), label: 'Items', message: 'Required', row: 3 },
      { id: fieldDomId('zzz'), label: 'zzz', message: 'Unknown', row: undefined },
    ],
  );
});

test('buildErrorSummary empty and distinct messages', () => {
  assert.deepEqual(buildErrorSummary([], { email: 'Email' }), []);
  const entries = buildErrorSummary(
    [
      { field: 'email', message: 'A' },
      { field: 'email', message: 'B' },
    ],
    { email: 'Email' },
  );
  assert.equal(entries.length, 2);
});
