import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AllowlistError,
  createAllowlistReader,
  createIpAllowed,
  isAllowed,
  MAX_ENTRIES,
  parseAllowlist,
} from '../../src/auth/ip-allow.mjs';

const list = (text) => parseAllowlist(text);

test('the empty string and an unset value give an empty list', () => {
  assert.deepEqual(list(''), []);
  assert.deepEqual(parseAllowlist(undefined), []);
});

test('entries are trimmed and blanks dropped', () => {
  assert.deepEqual(list(' 203.0.113.9 , ,2001:db8::1,'), ['203.0.113.9', '2001:db8::1']);
});

test('IPv4, IPv6 and CIDR entries are accepted', () => {
  assert.equal(list('10.0.0.0/8,192.0.2.7,2001:db8::/32,::1').length, 4);
});

test('51 entries are refused and 50 are accepted', () => {
  const make = (n) => Array.from({ length: n }, (_, i) => `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`).join(',');
  assert.equal(list(make(MAX_ENTRIES)).length, MAX_ENTRIES);
  assert.throws(() => list(make(MAX_ENTRIES + 1)), AllowlistError);
});

test('a scheme, a host name, a port and a zone are refused', () => {
  for (const bad of [
    'http://203.0.113.9',
    'example.com',
    '203.0.113.9:8080',
    '[2001:db8::1]:443',
    'fe80::1%eth0',
    '203.0.113.9/24/1',
  ])
    assert.throws(() => list(bad), AllowlistError, bad);
});

test('prefix lengths out of range or not numbers are refused', () => {
  for (const bad of ['10.0.0.0/33', '::/129', '10.0.0.0/-1', '10.0.0.0/abc', '10.0.0.0/', '10.0.0.0/ 8'])
    assert.throws(() => list(bad), AllowlistError, bad);
});

test('an empty list allows every address, including a missing one', () => {
  assert.equal(isAllowed(list(''), null), true);
  assert.equal(isAllowed(list(''), '198.51.100.1'), true);
});

test('an address inside any entry is allowed and outside all is refused', () => {
  const entries = list('203.0.113.0/24,2001:db8::/32');
  assert.equal(isAllowed(entries, '203.0.113.200'), true);
  assert.equal(isAllowed(entries, '2001:db8:1::5'), true);
  assert.equal(isAllowed(entries, '203.0.114.1'), false);
});

test('an IPv4-mapped IPv6 address matches an IPv4 range', () => {
  assert.equal(isAllowed(list('203.0.113.0/24'), '::ffff:203.0.113.9'), true);
  assert.equal(isAllowed(list('203.0.113.0/24'), '::ffff:203.0.114.9'), false);
});

test('a /0 entry matches every address of its family only', () => {
  assert.equal(isAllowed(list('0.0.0.0/0'), '8.8.8.8'), true);
  assert.equal(isAllowed(list('0.0.0.0/0'), '2001:db8::1'), false);
});

test('a missing or unparseable address is refused when a list exists', () => {
  const entries = list('0.0.0.0/0');
  for (const address of [null, undefined, '', 'not-an-address', '203.0.113.9/24', 'fe80::1%eth0'])
    assert.equal(isAllowed(entries, address), false, String(address));
});

test('the reader caches for one second and clear() forces a fresh read', async () => {
  let reads = 0;
  let value = '203.0.113.9';
  let at = 0;
  const reader = createAllowlistReader({
    store: {},
    settings: {
      get: async () => {
        reads += 1;
        return value;
      },
    },
    now: () => at,
  });
  await reader.entries();
  value = '198.51.100.1';
  at = 500;
  assert.deepEqual(await reader.entries(), ['203.0.113.9']);
  at = 1500;
  assert.deepEqual(await reader.entries(), ['198.51.100.1']);
  value = '192.0.2.1';
  reader.clear();
  assert.deepEqual(await reader.entries(), ['192.0.2.1']);
  assert.equal(reads, 3);
});

test('createIpAllowed skips API-key and customer actors and refuses when the stored list cannot be read', async () => {
  const broken = createIpAllowed({
    entries: async () => {
      throw new Error('bad');
    },
  });
  assert.equal(await broken({ type: 'api-key', ip: '8.8.8.8' }), true);
  assert.equal(await broken({ type: 'staff', ip: '8.8.8.8' }), false);
});
