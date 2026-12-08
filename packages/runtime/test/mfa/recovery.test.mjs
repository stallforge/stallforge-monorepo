import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode } from '../../src/mfa/recovery.mjs';

test('generateRecoveryCodes returns 10 distinct codes and hashes are not empty or cleartext', () => {
  const codes = generateRecoveryCodes(10);
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) {
    assert.match(code, /^[a-z0-9]{5}-[a-z0-9]{5}$/);
    const hash = hashRecoveryCode(code);
    assert.ok(hash.startsWith('sha256:'));
    assert.notEqual(hash, `sha256:${crypto.createHash('sha256').update('', 'utf8').digest('hex')}`);
    assert.notEqual(hash, code);
  }
});

test('normalizeRecoveryCode accepts upper case and a missing hyphen', () => {
  assert.equal(normalizeRecoveryCode('ABCDE-FGHJK'), 'abcde-fghjk');
  assert.equal(normalizeRecoveryCode('abcdefghjk'), 'abcde-fghjk');
});
