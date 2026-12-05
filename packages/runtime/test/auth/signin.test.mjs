import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthError } from '../../src/auth/errors.mjs';
import { importCredential } from '../../src/auth/identities.mjs';
import { LOCKOUT_DEFAULTS, lockDurationMs } from '../../src/auth/signin.mjs';
import { argon2Available, counters, hashPassword } from '../../src/crypto/password.mjs';
import { hashToken } from '../../src/crypto/tokens.mjs';
import { addUser, failureReasons, makeCore, randomPassword } from './helpers.mjs';

const noArgon = argon2Available() ? false : 'not run: crypto.argon2 is not available on this Node';
const WRONG = 'wrong-password-123';
const attempt = (t, email, password, ip = '203.0.113.7') => t.signIn({ email, password, ip, requestId: 'req-1' });
const expectInvalid = (promise) =>
  assert.rejects(
    promise,
    (error) =>
      error instanceof AuthError &&
      error.code === 'auth_invalid_credentials' &&
      error.message === 'The email or password is not correct.',
  );

test('tracer: sign in end to end; the hash is tagged and the session token exists only as a hash', {
  skip: noArgon,
}, async () => {
  const t = await makeCore();
  try {
    const { identity, password } = await addUser(t);
    const result = await attempt(t, 'USER@Example.invalid', password);
    assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(result.identity.id, identity.id);
    const credential = await t.store.get('SELECT hash, algorithm FROM credentials WHERE identity_id = ?', [
      identity.id,
    ]);
    assert.match(credential.hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.equal(credential.algorithm, 'argon2id');
    const session = await t.store.get('SELECT token_hash FROM sessions WHERE identity_id = ?', [identity.id]);
    assert.equal(session.token_hash, hashToken(result.token));
    assert.ok(session.token_hash.startsWith('sha256:'));
    const dump = JSON.stringify([
      await t.store.all('SELECT * FROM sessions'),
      await t.store.all('SELECT * FROM audit_log'),
      await t.store.all('SELECT id, email, display_name FROM identities'),
    ]);
    assert.ok(!dump.includes(result.token) && !dump.includes(password), 'no token or password in rows');
    assert.equal((await t.sessions.resolve(result.token)).identity.id, identity.id);
    assert.equal(
      (await t.store.all("SELECT id FROM audit_log WHERE action = 'auth.sign_in' AND outcome = 'success'")).length,
      1,
    );
  } finally {
    await t.close();
  }
});

test('an unknown, wrong, locked and disabled identity each cost one derivation and give one message', async () => {
  const t = await makeCore();
  try {
    const { password } = await addUser(t, { email: 'cost@example.invalid' });
    const off = await addUser(t, { email: 'off@example.invalid' });
    await t.store.transaction((tx) =>
      t.identities.disable(tx, { identityId: off.identity.id, actor: { type: 'system' } }),
    );
    const cost = async (fn) => {
      const before = counters.derivations;
      await fn();
      return counters.derivations - before;
    };
    assert.equal(await cost(() => expectInvalid(attempt(t, 'nobody@example.invalid', password))), 1);
    assert.equal(await cost(() => expectInvalid(attempt(t, 'off@example.invalid', off.password))), 1);
    assert.equal(await cost(() => expectInvalid(attempt(t, 'cost@example.invalid', WRONG))), 1);
    for (let i = 0; i < 4; i += 1) await expectInvalid(attempt(t, 'cost@example.invalid', WRONG));
    assert.equal(await cost(() => expectInvalid(attempt(t, 'cost@example.invalid', password))), 1, 'locked');
    const fresh = await addUser(t, { email: 'ok@example.invalid' });
    assert.equal(await cost(() => attempt(t, 'ok@example.invalid', fresh.password)), 1, 'a success also costs one');
    assert.deepEqual(
      new Set(await failureReasons(t)),
      new Set(['unknown_identity', 'disabled', 'wrong_password', 'locked']),
    );
  } finally {
    await t.close();
  }
});

test('five consecutive failures lock for 15 minutes, the next lock doubles, and the cap is 24 hours', async () => {
  const t = await makeCore();
  try {
    const { password } = await addUser(t);
    const email = 'user@example.invalid';
    for (let i = 0; i < 5; i += 1) await expectInvalid(attempt(t, email, WRONG));
    await expectInvalid(attempt(t, email, password));
    t.clock.advance(14 * 60_000);
    await expectInvalid(attempt(t, email, password));
    t.clock.advance(61_000);
    for (let i = 0; i < 5; i += 1) await expectInvalid(attempt(t, email, WRONG));
    t.clock.advance(29 * 60_000);
    await expectInvalid(attempt(t, email, password));
    t.clock.advance(2 * 60_000);
    assert.equal((await attempt(t, email, password)).identity.email, email);
    const row = await t.store.get(
      "SELECT failed_count, lock_level, locked_until FROM credentials WHERE kind = 'password'",
    );
    assert.deepEqual(
      [Number(row.failed_count), Number(row.lock_level), row.locked_until],
      [0, 0, null],
      'a success resets everything',
    );
    assert.deepEqual(
      [1, 2, 3, 7, 8, 30].map((level) => lockDurationMs(level)),
      [900_000, 1_800_000, 3_600_000, 57_600_000, 86_400_000, 86_400_000],
    );
    assert.equal(LOCKOUT_DEFAULTS.threshold, 5);
  } finally {
    await t.close();
  }
});

test('a burst of parallel guesses is charged before it is checked, so at most five reach the verifier', async () => {
  const t = await makeCore();
  try {
    const { password } = await addUser(t);
    const settled = await Promise.allSettled(
      Array.from({ length: 30 }, () => attempt(t, 'user@example.invalid', WRONG)),
    );
    assert.ok(settled.every((item) => item.status === 'rejected'));
    const reasons = await failureReasons(t);
    assert.equal(reasons.filter((reason) => reason === 'wrong_password').length, 5);
    assert.equal(reasons.filter((reason) => reason === 'locked').length, 25);
    await expectInvalid(attempt(t, 'user@example.invalid', password));
  } finally {
    await t.close();
  }
});

test('the per-IP window refuses with a retry time and recovers; a success resets the failure counter', async () => {
  const t = await makeCore({ ipLimit: { max: 3, windowMs: 60_000 } });
  try {
    const { password } = await addUser(t);
    await expectInvalid(attempt(t, 'user@example.invalid', WRONG));
    await expectInvalid(attempt(t, 'user@example.invalid', WRONG));
    await attempt(t, 'user@example.invalid', password);
    assert.equal(
      Number((await t.store.get("SELECT failed_count FROM credentials WHERE kind = 'password'")).failed_count),
      0,
    );
    await assert.rejects(
      attempt(t, 'user@example.invalid', password),
      (error) => error.code === 'auth_rate_limited' && error.details.retryAfterSeconds > 0,
    );
    await attempt(t, 'user@example.invalid', password, '203.0.113.99');
    t.clock.advance(61_000);
    await attempt(t, 'user@example.invalid', password);
    assert.equal(
      (await failureReasons(t)).filter((reason) => reason === 'ip_rate_limited').length,
      1,
      'refusals are audited once per window',
    );
  } finally {
    await t.close();
  }
});

test('an imported scrypt hash signs in and is replaced by argon2id once', { skip: noArgon }, async () => {
  const t = await makeCore();
  try {
    const password = randomPassword();
    const credential = importCredential(await hashPassword(password, { algorithm: 'scrypt' }));
    assert.equal(credential.algorithm, 'scrypt');
    const { identity } = await addUser(t, { credential, password });
    await attempt(t, 'user@example.invalid', password);
    const first = await t.store.get(
      "SELECT hash, algorithm FROM credentials WHERE identity_id = ? AND kind = 'password'",
      [identity.id],
    );
    assert.match(first.hash, /^\$argon2id\$/);
    assert.equal(first.algorithm, 'argon2id');
    await attempt(t, 'user@example.invalid', password);
    const second = await t.store.get("SELECT hash FROM credentials WHERE identity_id = ? AND kind = 'password'", [
      identity.id,
    ]);
    assert.equal(second.hash, first.hash, 'no second rehash');
    assert.throws(
      () => importCredential('$2b$12$notarecognisedhash'),
      (error) => error.code === 'auth_password_policy',
    );
  } finally {
    await t.close();
  }
});

test('password rules apply when a password is set; an over-long attempt is just a failed sign-in; the disable guard can veto', async () => {
  const t = await makeCore({
    beforeDisable: async () => {
      throw new AuthError('auth_guard', 'the last superuser cannot be disabled');
    },
  });
  try {
    await assert.rejects(
      t.identities.prepareCredential('a'.repeat(11)),
      (error) => error.code === 'auth_password_policy',
    );
    await assert.rejects(
      t.identities.prepareCredential('a'.repeat(129)),
      (error) => error.code === 'auth_password_policy',
    );
    const { identity, password } = await addUser(t);
    await expectInvalid(attempt(t, 'user@example.invalid', 'x'.repeat(2000)));
    await assert.rejects(
      t.store.transaction((tx) => t.identities.disable(tx, { identityId: identity.id })),
      (error) => error.code === 'auth_guard',
    );
    assert.equal((await t.identities.getById(t.store, identity.id)).status, 'active');
    await attempt(t, 'user@example.invalid', password);
  } finally {
    await t.close();
  }
});
