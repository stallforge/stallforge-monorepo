import assert from 'node:assert/strict';
import test from 'node:test';
import { findShapeProblem } from '../src/shape.mjs';

const moneyNames = [
  'amount',
  'price',
  'total',
  'tax',
  'captured',
  'refunded',
  'unit_price',
  'refund_amount',
  'fee_minor',
  'tax_minor',
];
for (const name of moneyNames) {
  test(`a number in the money field ${name} is refused and a string of minor units is accepted`, () => {
    assert.equal(findShapeProblem({ [name]: 1000 })?.reason, 'money_not_string');
    assert.equal(findShapeProblem({ [name]: 12.5 })?.reason, 'money_not_string');
    assert.equal(findShapeProblem({ nested: [{ [name]: 1 }] })?.path, `$.nested[0].${name}`);
    assert.equal(findShapeProblem({ [name]: '1000' }), null);
    assert.equal(findShapeProblem({ [name]: null }), null);
  });
}

test('counts and sequences stay numbers', () => {
  assert.equal(
    findShapeProblem({ attempts: 3, sequence: 41, quantity: 2, page_size: 50, length: 16, total_count: 7 }),
    null,
  );
});

test('date-named fields must be ISO strings or null', () => {
  for (const good of ['2026-12-01', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.123+02:00', null]) {
    assert.equal(findShapeProblem({ created_at: good, due_date: good, date: good }), null, String(good));
  }
  for (const bad of [
    1_700_000_000,
    '12/01/2026',
    '2026-12-01 10:00:00',
    '2026-13-45T00:00:00Z',
    true,
    {},
    new Date(),
  ]) {
    assert.equal(findShapeProblem({ created_at: bad })?.reason, 'date_not_iso', String(bad));
  }
  assert.equal(findShapeProblem({ list: [{ expires_at: 5 }] })?.path, '$.list[0].expires_at');
});

test('other fields are not inspected for dates or money, and the first problem is reported', () => {
  assert.equal(findShapeProblem({ name: 5, created: 5, note: 'x' }), null);
  assert.equal(findShapeProblem(5), null);
  assert.equal(findShapeProblem(null), null);
  assert.equal(findShapeProblem({ amount: 1, created_at: 2 }).path, '$.amount');
});
