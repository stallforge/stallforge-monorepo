import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeBase32, encodeBase32 } from '../../src/mfa/base32.mjs';

const VECTORS = [
  ['', ''],
  ['f', 'MY'],
  ['fo', 'MZXQ'],
  ['foo', 'MZXW6'],
  ['foob', 'MZXW6YQ'],
  ['fooba', 'MZXW6YTB'],
  ['foobar', 'MZXW6YTBOI'],
];

test('encodeBase32 matches RFC 4648 vectors without padding', () => {
  for (const [plain, encoded] of VECTORS) {
    assert.equal(encodeBase32(Buffer.from(plain, 'ascii')), encoded);
  }
});

test('decodeBase32 accepts lower case and spaces and rejects other characters', () => {
  assert.equal(decodeBase32('mzxw6ytboi').toString('ascii'), 'foobar');
  assert.equal(decodeBase32('MZ XW 6Y TB OI').toString('ascii'), 'foobar');
  assert.equal(decodeBase32('MZXW6YTBOI======').toString('ascii'), 'foobar');
  assert.throws(() => decodeBase32('MZXW6YTBOI!'), /invalid base32/);
});
