import assert from 'node:assert/strict';
import test from 'node:test';
import { createLinks } from '../../src/auth/links.mjs';
import { createOutbox } from '../../src/auth/outbox.mjs';
import { createRateLimiter } from '../../src/auth/rate-limit.mjs';
import { addUser, makeCore, randomPassword } from './helpers.mjs';

const MIN = 60_000;
async function setup({ resetMax = 50 } = {}) {
  const t = await makeCore();
  const outbox = createOutbox({ clock: t.clock.now });
  const resetLimiter = createRateLimiter({ max: resetMax, windowMs: 3_600_000, clock: () => t.clock.now().getTime() });
  const links = createLinks({
    store: t.store,
    audit: t.audit,
    identities: t.identities,
    outbox,
    resetLimiter,
    clock: t.clock.now,
    linkBases: { password_reset: 'https://shop.example.invalid/reset' },
  });
  const last = async (kind) => (await outbox.listPending(t.store, { kind })).at(-1);
  return { ...t, outbox, links, last };
}
const reset = async (t, email = 'user@example.invalid') => {
  t.clock.advance(1000);
  await t.links.requestPasswordReset({ email, ip: '203.0.113.7' });
};

test('reset: the token is mailed through the outbox, stored hashed, single use, and ends every session', async () => {
  const t = await setup();
  try {
    const { password } = await addUser(t);
    const session = await t.signIn({ email: 'user@example.invalid', password, ip: '203.0.113.7' });
    await reset(t);
    const message = await t.last('password_reset');
    assert.equal(message.recipient, 'user@example.invalid');
    assert.ok(message.payload.url.startsWith('https://shop.example.invalid/reset?token='));
    const dump = JSON.stringify(await t.store.all('SELECT * FROM auth_tokens'));
    assert.ok(!dump.includes(message.payload.token) && dump.includes('sha256:'));
    const next = randomPassword();
    await t.links.completePasswordReset({ token: message.payload.token, password: next, ip: '203.0.113.7' });
    assert.equal(await t.sessions.resolve(session.token), null);
    await assert.rejects(
      t.signIn({ email: 'user@example.invalid', password, ip: '203.0.113.8' }),
      (error) => error.code === 'auth_invalid_credentials',
    );
    assert.ok(await t.signIn({ email: 'user@example.invalid', password: next, ip: '203.0.113.9' }));
    await assert.rejects(
      t.links.completePasswordReset({ token: message.payload.token, password: randomPassword() }),
      (error) => error.code === 'auth_token_invalid',
    );
    assert.equal(
      (await t.identities.getByEmail(t.store, 'user@example.invalid')).emailVerified,
      true,
      'a reset proves control of the mailbox',
    );
  } finally {
    await t.close();
  }
});

test('a newer link replaces the older one, at most three are issued per hour, an unknown email gets the same answer', async () => {
  const t = await setup();
  try {
    await addUser(t);
    await reset(t);
    const first = await t.last('password_reset');
    await reset(t);
    const second = await t.last('password_reset');
    await assert.rejects(
      t.links.completePasswordReset({ token: first.payload.token, password: randomPassword() }),
      (error) => error.code === 'auth_token_invalid',
    );
    await reset(t);
    await reset(t);
    assert.equal((await t.outbox.listPending(t.store, { kind: 'password_reset' })).length, 3);
    assert.ok(second.payload.token !== first.payload.token);
    assert.equal(await t.links.requestPasswordReset({ email: 'nobody@example.invalid', ip: '203.0.113.7' }), undefined);
    assert.equal((await t.outbox.listPending(t.store)).length, 3, 'nothing queued for an unknown email');
    const rows = await t.store.all(
      "SELECT details_json FROM audit_log WHERE action = 'auth.password_reset_request' AND outcome = 'failure'",
    );
    assert.equal(JSON.parse(rows[0].details_json).reason, 'unknown_identity');
  } finally {
    await t.close();
  }
});

test('an expired token fails, and a policy failure does not burn the token', async () => {
  const t = await setup();
  try {
    await addUser(t);
    await reset(t);
    const message = await t.last('password_reset');
    await assert.rejects(
      t.links.completePasswordReset({ token: message.payload.token, password: 'short' }),
      (error) => error.code === 'auth_password_policy',
    );
    t.clock.advance(59 * MIN);
    await t.links.completePasswordReset({ token: message.payload.token, password: randomPassword() });
    await reset(t);
    const late = await t.last('password_reset');
    t.clock.advance(61 * MIN);
    await assert.rejects(
      t.links.completePasswordReset({ token: late.payload.token, password: randomPassword() }),
      (error) => error.code === 'auth_token_invalid',
    );
  } finally {
    await t.close();
  }
});

test('verification: a link confirms the email once; a verified identity gets no new link', async () => {
  const t = await setup();
  try {
    const { identity } = await addUser(t);
    assert.equal(identity.emailVerified, false);
    await t.links.requestEmailVerification({ identityId: identity.id });
    const message = await t.last('email_verify');
    await t.links.confirmEmail({ token: message.payload.token });
    assert.equal((await t.identities.getById(t.store, identity.id)).emailVerified, true);
    await assert.rejects(
      t.links.confirmEmail({ token: message.payload.token }),
      (error) => error.code === 'auth_token_invalid',
    );
    await t.links.requestEmailVerification({ identityId: identity.id });
    assert.equal((await t.outbox.listPending(t.store, { kind: 'email_verify' })).length, 0);
  } finally {
    await t.close();
  }
});

test('the outbox scrubs a delivered payload and purges expired messages; the request window refuses extra callers', async () => {
  const t = await setup({ resetMax: 2 });
  try {
    await addUser(t);
    await reset(t);
    const message = await t.last('password_reset');
    await t.store.transaction((tx) => t.outbox.markSent(tx, message.id));
    const row = await t.store.get('SELECT status, payload_json FROM outbox_messages WHERE id = ?', [message.id]);
    assert.deepEqual([row.status, row.payload_json], ['sent', '{}']);
    await reset(t);
    t.clock.advance(2 * 3_600_000);
    assert.ok((await t.outbox.purge(t.store)) >= 1);
    await t.links.requestPasswordReset({ email: 'user@example.invalid', ip: '198.51.100.1' });
    await t.links.requestPasswordReset({ email: 'user@example.invalid', ip: '198.51.100.1' });
    await assert.rejects(
      t.links.requestPasswordReset({ email: 'user@example.invalid', ip: '198.51.100.1' }),
      (error) => error.code === 'auth_rate_limited',
    );
  } finally {
    await t.close();
  }
});
