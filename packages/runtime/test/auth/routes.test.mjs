import assert from 'node:assert/strict';
import test from 'node:test';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { routes } from '../../src/auth/auth.routes.mjs';
import { createAuthService } from '../../src/auth/service.mjs';
import { call, makeLayer } from '../http/helpers.mjs';
import { addUser, makeBase, randomPassword } from './helpers.mjs';

async function boot(options = {}) {
  const base = await makeBase();
  const auth = createAuthService({
    store: base.store,
    audit: base.audit,
    clock: base.clock.now,
    publicUrl: 'https://shop.example.invalid',
    beforeDisable: async () => {},
    ...options,
  });
  const { layer } = makeLayer(routes, {
    authenticate: auth.authenticate,
    services: { auth },
    clientIp: (request) => request.headers.get('x-test-ip') ?? '198.51.100.1',
  });
  const user = await addUser({ store: base.store, identities: auth.identities });
  return { ...base, auth, layer, user };
}
const signIn = (t, body = {}, headers = {}) =>
  call(t.layer, 'POST', '/api/auth/sign-in', {
    body: { email: 'user@example.invalid', password: t.user.password, ...body },
    headers,
  });
const pick = (response) => ({ code: response.json.error.code, message: response.json.error.message });
const cookieOf = (response) =>
  response.headers
    .getSetCookie()
    .find((value) => value.startsWith('__Host-sid='))
    .split(';')[0];

test('the closed error list has every code the sign-in code can produce', () => {
  const listed = new Set(errorCodes.codes.map((entry) => entry.code));
  for (const code of ['unauthenticated', 'rate_limited', 'bad_input', 'conflict', 'not_found', 'precondition_failed'])
    assert.ok(listed.has(code), code);
});

test('cookie mode: sign in sets the host cookie without a body token; the session works; sign-out ends it', async () => {
  const t = await boot();
  try {
    const response = await signIn(t);
    assert.equal(response.status, 200);
    assert.equal(response.json.identity.email, 'user@example.invalid');
    assert.equal(response.json.token, undefined);
    const header = response.headers.getSetCookie().find((value) => value.startsWith('__Host-sid='));
    for (const part of ['Path=/', 'Secure', 'HttpOnly', 'SameSite=Strict']) assert.ok(header.includes(part), part);
    assert.ok(!/domain=/i.test(header));
    const cookie = cookieOf(response);
    assert.equal(
      (await call(t.layer, 'GET', '/api/auth/session', { headers: { cookie } })).json.identity.id,
      t.user.identity.id,
    );
    const out = await call(t.layer, 'POST', '/api/auth/sign-out', { headers: { cookie } });
    assert.equal(out.status, 204);
    assert.ok(out.headers.getSetCookie().some((value) => value.includes('Max-Age=0')));
    const again = await call(t.layer, 'GET', '/api/auth/session', { headers: { cookie } });
    assert.equal(again.status, 401);
    assert.equal(again.json.error.code, 'unauthenticated');
  } finally {
    await t.close();
  }
});

test('bearer mode: without a secure public URL the token is returned in the body and cookie mode is refused', async () => {
  const t = await boot({ publicUrl: 'http://shop.example.invalid' });
  try {
    const response = await signIn(t);
    assert.equal(response.status, 200);
    assert.match(response.json.token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(response.headers.getSetCookie().length, 0);
    const me = await call(t.layer, 'GET', '/api/auth/session', {
      headers: { authorization: `Bearer ${response.json.token}` },
    });
    assert.equal(me.status, 200);
    assert.equal((await signIn(t, { mode: 'cookie' })).status, 400);
  } finally {
    await t.close();
  }
});

test('failures look the same: unknown, wrong password and locked all answer one 401; the window answers 429 with retry-after', async () => {
  const t = await boot({ ipLimit: { max: 7, windowMs: 60_000 } });
  try {
    const unknown = await signIn(t, { email: 'nobody@example.invalid' });
    const wrong = await signIn(t, { password: 'wrong-password-123' });
    assert.deepEqual([unknown.status, wrong.status], [401, 401]);
    assert.deepEqual(pick(unknown), pick(wrong));
    for (let i = 0; i < 4; i += 1) await signIn(t, { password: 'wrong-password-123' });
    const locked = await signIn(t);
    assert.equal(locked.status, 401);
    assert.deepEqual(pick(locked), pick(wrong));
    await signIn(t, {}, { 'x-test-ip': '203.0.113.50' });
    const refused = await signIn(t);
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers.get('retry-after')) > 0);
  } finally {
    await t.close();
  }
});

test('verification and reset links work through the routes and never reveal whether an email exists', async () => {
  const t = await boot();
  try {
    const cookie = cookieOf(await signIn(t));
    assert.equal(
      (await call(t.layer, 'POST', '/api/auth/email-verification/request', { headers: { cookie } })).status,
      202,
    );
    const [mail] = await t.auth.outbox.listPending(t.store, { kind: 'email_verify' });
    assert.equal(
      (await call(t.layer, 'POST', '/api/auth/email-verification/confirm', { body: { token: mail.payload.token } }))
        .status,
      200,
    );
    assert.equal(
      (await call(t.layer, 'GET', '/api/auth/session', { headers: { cookie } })).json.identity.email_verified,
      true,
    );
    const known = await call(t.layer, 'POST', '/api/auth/password-reset/request', {
      body: { email: 'user@example.invalid' },
    });
    const unknown = await call(t.layer, 'POST', '/api/auth/password-reset/request', {
      body: { email: 'nobody@example.invalid' },
    });
    assert.deepEqual([known.status, unknown.status], [202, 202]);
    assert.deepEqual(known.json, unknown.json);
    const [message] = await t.auth.outbox.listPending(t.store, { kind: 'password_reset' });
    const next = randomPassword();
    assert.equal(
      (
        await call(t.layer, 'POST', '/api/auth/password-reset/complete', {
          body: { token: message.payload.token, password: next },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await call(t.layer, 'POST', '/api/auth/password-reset/complete', {
          body: { token: message.payload.token, password: next },
        })
      ).status,
      400,
    );
    assert.equal(
      (await call(t.layer, 'GET', '/api/auth/session', { headers: { cookie } })).status,
      401,
      'the reset ended the session',
    );
    assert.equal((await signIn(t, { password: next }, { 'x-test-ip': '203.0.113.70' })).status, 200);
  } finally {
    await t.close();
  }
});

test('every route declares a policy, public ones carry a reason, and none can be replayed through the idempotency store', () => {
  assert.equal(routes.length, 7);
  assert.ok(routes.every((route) => route.policy !== null));
  for (const route of routes.filter((item) => item.policy.public === true))
    assert.match(route.policy.reason, /^sign-in: /);
  for (const route of routes.filter((item) => item.method !== 'GET')) assert.equal(route.idempotency, 'none', route.id);
});
