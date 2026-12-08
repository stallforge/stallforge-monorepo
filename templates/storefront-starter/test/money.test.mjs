import assert from 'node:assert/strict';
import test from 'node:test';
import { toMinor } from '../src/lib/money.ts';

test('toMinor converts by string math', () => {
  const cases = [
    ['12.5', 'INR', '1250'],
    ['12', 'INR', '1200'],
    ['0.5', 'INR', '50'],
    ['0', 'INR', '0'],
    ['0012.50', 'INR', '1250'],
    ['0.999', 'INR', null],
    ['-1', 'INR', null],
    ['', 'INR', null],
    ['1e3', 'INR', null],
    ['12,5', 'INR', null],
    ['12', 'JPY', '12'],
    ['12.0', 'JPY', null],
  ];
  for (const [input, currency, expected] of cases)
    assert.equal(toMinor(input, currency), expected, `${input} ${currency}`);
});

test('toMinor keeps a value above the safe integer range exact', () => {
  assert.equal(toMinor('90071992547409.93', 'INR'), '9007199254740993');
});
