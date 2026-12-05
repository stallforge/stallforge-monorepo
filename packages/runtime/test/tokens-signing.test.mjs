import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { createSigner, SigningError } from '../src/crypto/signing.mjs';
import { hashToken, randomToken, tokenMatches } from '../src/crypto/tokens.mjs';

const keyText = () => crypto.randomBytes(32).toString('base64');

test('tokens are random and stored as tagged SHA-256 hashes matched in constant time', () => {
  const tokens = Array.from({ length: 500 }, () => randomToken());
  assert.equal(new Set(tokens).size, 500);
  assert.match(tokens[0], /^[A-Za-z0-9_-]{43}$/);
  assert.throws(() => randomToken(8), RangeError);
  const stored = hashToken(tokens[0]);
  assert.match(stored, /^sha256:[0-9a-f]{64}$/);
  assert.equal(tokenMatches(tokens[0], stored), true);
  assert.equal(tokenMatches(`${tokens[0]}x`, stored), false);
  for (const bad of [null, undefined, '', 5]) assert.equal(tokenMatches(bad, stored), false);
  assert.throws(() => hashToken(''), TypeError);
});

test('a signed token verifies, expires, cannot override its own expiry, and resists tampering and another key', () => {
  const signer = createSigner({ keyText: keyText() });
  const token = signer.sign({ sub: 'u1', exp: 99999999999 }, { ttlSeconds: 60, now: () => 1_000_000 });
  const result = signer.verify(token, { now: () => 1_030_000 });
  assert.deepEqual([result.ok, result.claims.sub, result.claims.iat, result.claims.exp], [true, 'u1', 1000, 1060]);
  assert.deepEqual(signer.verify(token, { now: () => 1_061_000 }), { ok: false, reason: 'expired' });
  const [version, payload, mac] = token.split('.');
  const forged = Buffer.from(JSON.stringify({ sub: 'admin', iat: 1, exp: 99999999999 })).toString('base64url');
  assert.equal(signer.verify(`${version}.${forged}.${mac}`).reason, 'bad_signature');
  assert.equal(
    signer.verify(`${version}.${payload}.${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`).reason,
    'bad_signature',
  );
  assert.equal(createSigner({ keyText: keyText() }).verify(token).reason, 'bad_signature');
  for (const bad of ['', 'a.b', 'v2.a.b', 5, 'v1.a.b.c', 'x'.repeat(5000)]) assert.equal(signer.verify(bad).ok, false);
  assert.throws(() => signer.sign({}, { ttlSeconds: 0 }), RangeError);
});

test('there is no default signing key; short or non-canonical keys are refused; the master key cannot be reused', () => {
  for (const [input, code] of [
    [{}, 'signing_key_missing'],
    [{ keyText: '' }, 'signing_key_missing'],
    [{ keyText: crypto.randomBytes(16).toString('base64') }, 'signing_key_invalid'],
    [{ keyText: `${keyText()} ` }, 'signing_key_invalid'],
  ]) {
    assert.throws(
      () => createSigner(input),
      (error) => error instanceof SigningError && error.code === code,
    );
  }
  const master = crypto.randomBytes(32);
  assert.throws(
    () => createSigner({ keyText: master.toString('base64'), forbidEqualTo: [master] }),
    (error) => error.code === 'signing_key_reuse',
  );
});
