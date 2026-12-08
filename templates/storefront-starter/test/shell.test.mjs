import assert from 'node:assert/strict';
import test from 'node:test';
import { formatMinor } from '../src/lib/money.ts';
import { isTheme, safeReturnPath } from '../src/lib/redirect.ts';

const site = 'https://shop.example.test';

test('safeReturnPath keeps same-origin paths and refuses everything else', () => {
  assert.equal(safeReturnPath('https://shop.example.test/products/mug?x=1', site, '/'), '/products/mug?x=1');
  for (const bad of [
    null,
    undefined,
    '',
    'javascript:alert(1)',
    'https://evil.example.test/x',
    'https://shop.example.test.evil.test/x',
    'not a url',
    '//evil.example.test',
  ]) {
    assert.equal(safeReturnPath(bad, site, '/'), '/', String(bad));
  }
});

test('only the three theme names are accepted', () => {
  for (const ok of ['system', 'light', 'dark']) assert.equal(isTheme(ok), true);
  for (const bad of ['', 'Dark', 'blue', null, undefined, 1, 'dark; Path=/']) assert.equal(isTheme(bad), false);
});

test('money formats from the digit string with en-IN grouping', () => {
  assert.equal(formatMinor('129900', 'INR'), 'INR 1,299.00');
  assert.equal(formatMinor('123456700', 'INR'), 'INR 12,34,567.00');
  assert.equal(formatMinor('5', 'INR'), 'INR 0.05');
  assert.equal(formatMinor('1500', 'JPY'), 'JPY 1,500');
  assert.equal(formatMinor('-129900', 'INR'), '-INR 1,299.00');
  assert.throws(() => formatMinor('12.5', 'INR'));
});
