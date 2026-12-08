import assert from 'node:assert/strict';
import test from 'node:test';
import { hotp, stepAt, verifyTotp } from '../../src/mfa/totp.mjs';

const SECRET = Buffer.from('12345678901234567890', 'ascii');

test('hotp matches the RFC 6238 six-digit truncations', () => {
  assert.equal(hotp(SECRET, stepAt(59 * 1000)), '287082');
  assert.equal(hotp(SECRET, stepAt(1_111_111_109 * 1000)), '081804');
});

test('verifyTotp accepts the window and refuses replay and bad codes', () => {
  const at = 59 * 1000;
  assert.equal(verifyTotp(SECRET, '287082', at), stepAt(at));
  assert.equal(verifyTotp(SECRET, '287082', at, { lastStep: stepAt(at) }), null);
  assert.equal(verifyTotp(SECRET, '000000', at), null);
  assert.equal(verifyTotp(SECRET, '28708', at), null);
  assert.equal(verifyTotp(SECRET, 'abcdef', at), null);
});
