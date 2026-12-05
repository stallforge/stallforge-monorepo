import assert from 'node:assert/strict';
import test from 'node:test';
import { createLimiter } from '../src/crypto/limiter.mjs';
import {
  argon2Available,
  counters,
  deriveArgon2id,
  deriveScrypt,
  hashPassword,
  needsRehash,
  normalizePassword,
  PasswordPolicyError,
  parseHash,
  verifyPassword,
} from '../src/crypto/password.mjs';

const GOOD = 'correct horse battery staple';
const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';

test('Argon2id matches the published RFC 9106 vector', { skip: noArgon }, async () => {
  const tag = await deriveArgon2id({
    message: Buffer.alloc(32, 1),
    nonce: Buffer.alloc(16, 2),
    secret: Buffer.alloc(8, 3),
    associatedData: Buffer.alloc(12, 4),
    parallelism: 4,
    tagBytes: 32,
    memoryKiB: 32,
    passes: 3,
  });
  assert.equal(tag.toString('hex'), '0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659');
});

test('scrypt matches the RFC 7914 vectors', async () => {
  const one = await deriveScrypt({
    message: Buffer.alloc(0),
    salt: Buffer.alloc(0),
    logN: 4,
    r: 1,
    p: 1,
    tagBytes: 64,
  });
  assert.equal(
    one.toString('hex'),
    '77d6576238657b203b19ca42c18a0497f16b4844e3074ae8dfdffa3fede21442fcd0069ded0948f8326a753a0fc81f17e8d3e0fb2e0d3628cf35e20c38d18906',
  );
  const two = await deriveScrypt({
    message: Buffer.from('password'),
    salt: Buffer.from('NaCl'),
    logN: 10,
    r: 8,
    p: 16,
    tagBytes: 64,
  });
  assert.equal(
    two.toString('hex'),
    'fdbabe1c9d3472007856e7190d01e9fe7c6ad7cbc8237830e77376634b3731622eaf30d92e22a3886ff109279d9830dac727afb94a83ee6d8360cbdfa2cc0640',
  );
});

test('a hash is a salted Argon2id PHC string that verifies; composed and decomposed text match; an imported scrypt hash is flagged for rehash', {
  skip: noArgon,
}, async () => {
  const first = await hashPassword(GOOD);
  assert.match(first, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
  assert.notEqual(first, await hashPassword(GOOD));
  assert.deepEqual(await verifyPassword(GOOD, first), { ok: true, needsRehash: false });
  assert.deepEqual(await verifyPassword(`${GOOD}!`, first), { ok: false, needsRehash: false });
  const accented = await hashPassword('Pässwörd-12345');
  assert.equal((await verifyPassword('Pässwörd-12345', accented)).ok, true);
  const imported = await hashPassword(GOOD, { algorithm: 'scrypt' });
  assert.match(imported, /^\$scrypt\$ln=17,r=8,p=1\$/);
  assert.deepEqual(await verifyPassword(GOOD, imported), { ok: true, needsRehash: true });
  assert.equal(needsRehash(imported), true);
});

test('the length rule is 12 to 128 code points after NFKC', () => {
  assert.throws(() => normalizePassword('a'.repeat(11)), PasswordPolicyError);
  assert.equal(normalizePassword('a'.repeat(12)).length, 12);
  assert.equal(normalizePassword('a'.repeat(128)).length, 128);
  assert.throws(() => normalizePassword('a'.repeat(129)), /12 to 128/);
  assert.equal(Array.from(normalizePassword('\u{1F600}'.repeat(12))).length, 12);
  assert.equal(normalizePassword('ＡＢＣＤＥＦＧＨＩＪＫＬ'), 'ABCDEFGHIJKL');
  assert.throws(() => normalizePassword(12345678901234), PasswordPolicyError);
});

test('a missing, unreadable or over-long input fails and still costs one derivation; hostile stored parameters are refused', async () => {
  const before = counters.derivations;
  for (const stored of [
    null,
    undefined,
    'garbage',
    '$argon2id$v=19$m=999999999,t=2,p=1$c2FsdHNhbHRzYWx0$dGFndGFndGFndGFndGFndGFn',
  ]) {
    assert.deepEqual(await verifyPassword(GOOD, stored), { ok: false, needsRehash: false });
  }
  assert.equal(counters.derivations - before, 4);
  const hash = await hashPassword(GOOD);
  const mid = counters.derivations;
  assert.equal((await verifyPassword('x'.repeat(2000), hash)).ok, false);
  assert.equal(counters.derivations - mid, 1);
  const tag = 'dGFndGFndGFndGFndGFndGFndGFndGE';
  assert.equal(parseHash(`$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0$${tag}`)?.algorithm, 'argon2id');
  for (const stored of [
    `$argon2id$v=19$m=9999999,t=2,p=1$c2FsdHNhbHRzYWx0$${tag}`,
    `$argon2id$v=19$m=19456,t=99,p=1$c2FsdHNhbHRzYWx0$${tag}`,
    `$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$${tag}`,
    `$scrypt$ln=30,r=8,p=1$c2FsdHNhbHRzYWx0$${tag}`,
    '$md5$abc',
    'x'.repeat(600),
  ]) {
    assert.equal(parseHash(stored), null, stored.slice(0, 40));
  }
});

test('the limiter never runs more tasks at once than allowed and keeps results and errors apart', async () => {
  const limit = createLimiter(2);
  let running = 0;
  const task =
    (value, fail = false) =>
    async () => {
      running += 1;
      assert.ok(running <= 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running -= 1;
      if (fail) throw new Error('task failed');
      return value;
    };
  const results = await Promise.allSettled([
    limit(task(1)),
    limit(task(2, true)),
    limit(task(3)),
    limit(task(4)),
    limit(task(5)),
  ]);
  assert.deepEqual(
    results.map((item) => item.status),
    ['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled'],
  );
  assert.equal(limit.stats().peak, 2);
  assert.throws(() => createLimiter(0), RangeError);
});
