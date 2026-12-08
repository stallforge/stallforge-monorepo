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

import {
  cellState,
  matrixState,
  nextCell,
  rowState,
  summarize,
  toggleCell,
  toggleRow,
} from '../src/kit/logic/matrix.ts';
import { visibleColumns } from '../src/kit/logic/table-columns.ts';

const columns = [
  { id: 'a', priority: 1 as const },
  { id: 'b', priority: 2 as const },
  { id: 'c', priority: 3 as const },
  { id: 'd', priority: 2 as const },
];

test('visibleColumns keeps priority 1 at every width', () => {
  for (let width = 0; width <= 200; width += 10) {
    const { hidden } = visibleColumns(columns, width);
    assert.equal(
      hidden.some((c) => c.priority === 1),
      false,
    );
  }
});

test('visibleColumns thresholds 48 and 64', () => {
  assert.deepEqual(
    visibleColumns(columns, 30).shown.map((c) => c.id),
    ['a'],
  );
  assert.deepEqual(
    visibleColumns(columns, 50).shown.map((c) => c.id),
    ['a', 'b', 'd'],
  );
  assert.deepEqual(
    visibleColumns(columns, 70).shown.map((c) => c.id),
    ['a', 'b', 'c', 'd'],
  );
});

test('visibleColumns forced ids and order', () => {
  const { shown, hidden } = visibleColumns(columns, 10, new Set(['c']));
  assert.deepEqual(
    shown.map((c) => c.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    hidden.map((c) => c.id),
    ['b', 'd'],
  );
  const input = [...columns];
  visibleColumns(input, 10);
  assert.deepEqual(input, columns);
});

test('matrix row and cell states', () => {
  const resource = { id: 'orders', operations: ['read', 'write', 'refund'] };
  const none = new Set<string>();
  assert.equal(rowState(resource, none), 'none');
  const some = new Set(['orders:read']);
  assert.equal(rowState(resource, some), 'some');
  assert.equal(cellState(resource, some, 'read'), 'on');
  assert.equal(cellState(resource, some, 'write'), 'off');
  assert.equal(cellState(resource, some, 'ship'), 'absent');
  const all = new Set(['orders:*']);
  assert.equal(rowState(resource, all), 'all');
  assert.equal(cellState(resource, all, 'refund'), 'on');
});

test('toggleCell and toggleRow do not mutate input', () => {
  const resource = { id: 'orders', operations: ['read', 'write', 'refund'] };
  const held = new Set(['orders:*', 'catalog:read']);
  const before = [...held].sort();
  const offWrite = toggleCell(resource, held, 'write');
  assert.deepEqual([...held].sort(), before);
  assert.equal(offWrite.has('orders:*'), false);
  assert.equal(offWrite.has('orders:read'), true);
  assert.equal(offWrite.has('orders:refund'), true);
  assert.equal(offWrite.has('orders:write'), false);
  assert.equal(offWrite.has('catalog:read'), true);
  const absent = toggleCell(resource, held, 'ship');
  assert.deepEqual([...absent].sort(), before);
  const cleared = toggleRow(resource, held);
  assert.equal(cleared.has('orders:*'), false);
  assert.equal(cleared.has('catalog:read'), true);
  const fromNone = toggleRow(resource, new Set());
  assert.equal(fromNone.has('orders:*'), true);
});

test('matrixState and summarize', () => {
  const resources = [
    { id: 'orders', operations: ['read', 'write', 'refund'] },
    { id: 'catalog', operations: ['read'] },
  ];
  const held = new Set(['orders:read', 'orders:refund']);
  const state = matrixState(resources, held);
  assert.equal(state.orders.row, 'some');
  assert.equal(state.catalog.row, 'none');
  const orders = resources[0];
  assert.ok(orders);
  assert.deepEqual(summarize(orders, held), {
    resource: 'orders',
    view: true,
    edit: false,
    extras: ['refund'],
  });
});

test('nextCell navigation skips absent and respects rtl', () => {
  const focusable = [
    [true, true, false],
    [true, false, true],
  ];
  assert.deepEqual(nextCell(focusable, { row: 0, col: 0 }, 'ArrowRight'), { row: 0, col: 1 });
  assert.deepEqual(nextCell(focusable, { row: 0, col: 1 }, 'ArrowRight'), { row: 0, col: 1 });
  assert.deepEqual(nextCell(focusable, { row: 0, col: 0 }, 'ArrowDown'), { row: 1, col: 0 });
  assert.deepEqual(nextCell(focusable, { row: 1, col: 0 }, 'End'), { row: 1, col: 2 });
  assert.deepEqual(nextCell(focusable, { row: 1, col: 2 }, 'Home', { ctrl: true }), { row: 0, col: 0 });
  assert.deepEqual(nextCell(focusable, { row: 0, col: 1 }, 'ArrowLeft', { rtl: true }), { row: 0, col: 1 });
});
