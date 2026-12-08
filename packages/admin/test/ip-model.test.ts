import assert from 'node:assert/strict';
import test from 'node:test';
import { contains, excludesAddress, parseEntry, parseList } from '../src/pages/security/ip-model.ts';

const accepted = [
  '203.0.113.9',
  '203.0.113.0/24',
  '0.0.0.0/0',
  '2001:db8::1',
  '2001:db8::/32',
  '::1',
  '::ffff:203.0.113.9',
  'fe80::1:2:3:4:5',
];
const rejected = [
  '',
  'example.com',
  'http://203.0.113.9',
  '203.0.113.9:443',
  '203.0.113.256',
  '203.0.113.0/33',
  '2001:db8::/129',
  '1.2.3',
  '::1::2',
  'fe80::1%eth0',
  '203.0.113.0/24/1',
  '# office',
];

test('addresses the server accepts are accepted', () => {
  for (const v of accepted) assert.notEqual(parseEntry(v), null, v);
});
test('values the server refuses are refused', () => {
  for (const v of rejected) assert.equal(parseEntry(v), null, v);
});
test('ranges contain the right addresses', () => {
  const r = parseEntry('203.0.113.0/24')!;
  assert.equal(contains(r, '203.0.113.200'), true);
  assert.equal(contains(r, '203.0.114.1'), false);
  assert.equal(contains(r, '2001:db8::1'), false);
});
test('an IPv4-mapped IPv6 address matches an IPv4 range', () => {
  assert.equal(contains(parseEntry('203.0.113.0/24')!, '::ffff:203.0.113.9'), true);
});
test('IPv6 ranges match by prefix', () => {
  const r = parseEntry('2001:db8::/32')!;
  assert.equal(contains(r, '2001:db8:ffff::1'), true);
  assert.equal(contains(r, '2001:db9::1'), false);
});
test('the list parser reports the line of each bad value and ignores blank lines', () => {
  const out = parseList('203.0.113.9\n\nnot-an-address\n10.0.0.0/8\n');
  assert.deepEqual(out.entries, ['203.0.113.9', '10.0.0.0/8']);
  assert.deepEqual(out.errors, [{ line: 3, value: 'not-an-address' }]);
});
test('a list that leaves the observed address out is flagged, an empty list is not', () => {
  assert.equal(excludesAddress([], '203.0.113.9'), false);
  assert.equal(excludesAddress(['10.0.0.0/8'], '203.0.113.9'), true);
  assert.equal(excludesAddress(['203.0.113.0/24'], '203.0.113.9'), false);
  assert.equal(excludesAddress(['203.0.113.0/24'], null), true);
});
test('more than 50 entries is an error', () => {
  const text = Array.from({ length: 51 }, (_, i) => `10.0.0.${i}`).join('\n');
  assert.equal(parseList(text).errors.length, 1);
});
