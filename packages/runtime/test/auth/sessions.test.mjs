import assert from 'node:assert/strict';
import test from 'node:test';
import { chainAuthenticators, createSessionAuthenticator } from '../../src/auth/authenticate.mjs';
import {
  clearSessionCookie,
  cookieModeFor,
  readCookie,
  SESSION_COOKIE,
  serializeSessionCookie,
} from '../../src/auth/cookies.mjs';
import { createRateLimiter } from '../../src/auth/rate-limit.mjs';
import { addUser, makeCore } from './helpers.mjs';

const MIN = 60_000;
const signIn = (t, password) => t.signIn({ email: 'user@example.invalid', password, ip: '203.0.113.7' });

test('idle life is measured from the last use and absolute life is a hard stop', async () => {
  const t = await makeCore({ sessionAbsoluteMs: 180 * MIN, sessionIdleMs: 60 * MIN });
  try {
    const { password } = await addUser(t);
    const idle = await signIn(t, password);
    t.clock.advance(59 * MIN);
    assert.ok(await t.sessions.resolve(idle.token));
    t.clock.advance(59 * MIN);
    assert.ok(await t.sessions.resolve(idle.token), 'the earlier use moved the idle clock');
    t.clock.advance(61 * MIN);
    assert.equal(await t.sessions.resolve(idle.token), null);
    const hard = await signIn(t, password);
    for (let i = 0; i < 3; i += 1) {
      t.clock.advance(50 * MIN);
      assert.ok(await t.sessions.resolve(hard.token));
    }
    t.clock.advance(50 * MIN);
    assert.equal(await t.sessions.resolve(hard.token), null, 'past the absolute life');
  } finally {
    await t.close();
  }
});

test('a new password or a bumped epoch ends every older session; revoke is immediate; purge keeps live sessions', async () => {
  const t = await makeCore();
  try {
    const { identity, password } = await addUser(t);
    const a = await signIn(t, password);
    const b = await signIn(t, password);
    await t.store.transaction(async (tx) =>
      t.identities.setPassword(tx, {
        identityId: identity.id,
        credential: await t.identities.prepareCredential(`${password}-new`),
      }),
    );
    assert.equal(await t.sessions.resolve(a.token), null);
    assert.equal(await t.sessions.resolve(b.token), null);
    const c = await signIn(t, `${password}-new`);
    assert.ok(await t.sessions.resolve(c.token));
    await t.store.transaction((tx) => t.identities.bumpEpoch(tx, identity.id));
    assert.equal(await t.sessions.resolve(c.token), null, 'a provider change bumps the epoch');
    const d = await signIn(t, `${password}-new`);
    const found = await t.sessions.resolve(d.token);
    assert.ok(found);
    await t.store.transaction((tx) => t.sessions.revoke(tx, found.session.id));
    assert.equal(await t.sessions.resolve(d.token), null);
    const live = await signIn(t, `${password}-new`);
    t.clock.advance(15 * 86_400_000);
    const kept = await signIn(t, `${password}-new`);
    assert.ok((await t.sessions.purgeExpired()) >= 4);
    assert.ok(await t.sessions.resolve(kept.token));
    assert.equal(await t.sessions.resolve(live.token), null);
  } finally {
    await t.close();
  }
});

test('the authenticator reads a bearer token or the cookie, leaves dotted bearers to API keys and never throws', async () => {
  const t = await makeCore();
  try {
    const { identity, password } = await addUser(t);
    const { token } = await signIn(t, password);
    const authenticate = createSessionAuthenticator({ sessions: t.sessions });
    const viaBearer = await authenticate({ headers: { authorization: `Bearer ${token}` } });
    assert.equal(viaBearer.id, identity.id);
    assert.equal(viaBearer.type, 'staff');
    assert.ok(viaBearer.sessionId);
    assert.equal((await authenticate({ headers: { cookie: `a=1; ${SESSION_COOKIE}=${token}` } })).id, identity.id);
    for (const headers of [
      {},
      { authorization: `Bearer ${token}.x` },
      { authorization: 'Basic abc' },
      { authorization: 'Bearer short' },
      { cookie: `${SESSION_COOKIE}=nope` },
      { cookie: 'x'.repeat(5000) },
    ]) {
      assert.equal(await authenticate({ headers }), null);
    }
    const second = async () => ({ id: 'other', type: 'api-key' });
    assert.equal((await chainAuthenticators(authenticate, second)({ headers: {} })).id, 'other');
    assert.equal(
      (await chainAuthenticators(authenticate, second)({ headers: { authorization: `Bearer ${token}` } })).id,
      identity.id,
    );
  } finally {
    await t.close();
  }
});

test('the cookie is host-prefixed with the required attributes and cookie mode needs https or localhost', () => {
  const cookie = serializeSessionCookie('tok', 3600);
  assert.equal(cookie, '__Host-sid=tok; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600');
  assert.ok(!/domain/i.test(cookie));
  assert.match(clearSessionCookie(), /^__Host-sid=; .*Max-Age=0$/);
  assert.equal(readCookie('a=1; __Host-sid=abc; b=2', '__Host-sid'), 'abc');
  assert.equal(readCookie('a=1', '__Host-sid'), null);
  assert.deepEqual(
    [
      'https://shop.example.invalid',
      'http://localhost:3000',
      'http://127.0.0.1',
      'http://shop.example.invalid',
      'not a url',
      null,
    ].map(cookieModeFor),
    [true, true, true, false, false, false],
  );
});

test('the rate limiter is a sliding window, bounded in keys, and refuses once per window first', () => {
  let now = 0;
  const limiter = createRateLimiter({ max: 2, windowMs: 1000, maxKeys: 3, clock: () => now });
  assert.equal(limiter.hit('a').allowed, true);
  assert.equal(limiter.hit('a').allowed, true);
  const refused = limiter.hit('a');
  assert.deepEqual([refused.allowed, refused.first, refused.retryAfterSeconds], [false, true, 1]);
  assert.equal(limiter.hit('a').first, false);
  now = 1001;
  assert.equal(limiter.hit('a').allowed, true);
  for (const key of ['b', 'c', 'd', 'e']) limiter.hit(key);
  assert.ok(limiter.size() <= 3);
  assert.throws(() => createRateLimiter({ max: 0, windowMs: 10 }), RangeError);
});

test('a keep window holds an expired session 30 days, then purges it', async () => {
  const DAY = 86_400_000;
  const t = await makeCore({ sessionAbsoluteMs: 5 * DAY, sessionIdleMs: 10 * DAY, sessionKeepMs: 30 * DAY });
  try {
    const { password } = await addUser(t);
    const expired = await signIn(t, password);
    t.clock.advance(5 * DAY + 29 * DAY);
    assert.equal(await t.sessions.purgeExpired(), 0, 'inside the keep window nothing is deleted');
    assert.equal(await t.sessions.resolve(expired.token), null, 'the session still ends at expiry');
    t.clock.advance(2 * DAY);
    assert.equal(await t.sessions.purgeExpired(), 1);
  } finally {
    await t.close();
  }
});

test('a revoked session is held 30 days after the revoke, then purged', async () => {
  const DAY = 86_400_000;
  const t = await makeCore({ sessionAbsoluteMs: 365 * DAY, sessionIdleMs: 365 * DAY, sessionKeepMs: 30 * DAY });
  try {
    const { password } = await addUser(t);
    const revoked = await signIn(t, password);
    const found = await t.sessions.resolve(revoked.token);
    await t.store.transaction((tx) => t.sessions.revoke(tx, found.session.id));
    t.clock.advance(29 * DAY);
    assert.equal(await t.sessions.purgeExpired(), 0);
    t.clock.advance(2 * DAY);
    assert.equal(await t.sessions.purgeExpired(), 1);
  } finally {
    await t.close();
  }
});

test('a session that went idle is deleted 30 days after its idle limit', async () => {
  const DAY = 86_400_000;
  const t = await makeCore({ sessionAbsoluteMs: 365 * DAY, sessionIdleMs: 2 * DAY, sessionKeepMs: 30 * DAY });
  try {
    const { password } = await addUser(t);
    await signIn(t, password);
    t.clock.advance(2 * DAY + 29 * DAY);
    assert.equal(await t.sessions.purgeExpired(), 0);
    t.clock.advance(2 * DAY);
    assert.equal(await t.sessions.purgeExpired(), 1);
  } finally {
    await t.close();
  }
});
