import assert from 'node:assert/strict';
import test from 'node:test';
import { accountCookie, accountOptions, withSession } from '../src/lib/account-session.ts';
import { safeReturnPath } from '../src/lib/redirect.ts';

const SITE = 'https://shop.example.test';
const SESSION = 'sfc_abcdefghijklmnop.qrstuvwxyz0123456789';

function jar(initial = {}) {
  const values = new Map(Object.entries(initial));
  const writes = [];
  return {
    get: (name) => (values.has(name) && values.get(name) !== '' ? { value: values.get(name) } : undefined),
    set: (name, value, options) => {
      values.set(name, value);
      writes.push({ name, value, options });
    },
    writes,
  };
}

test('the cookie is read only when it matches the shape the host issues', () => {
  assert.equal(accountCookie.read(jar({ account_session: SESSION })), SESSION);
  for (const bad of [
    '',
    'short',
    'a;b'.padEnd(20, 'x'),
    'a b'.padEnd(20, 'x'),
    `${SESSION}\r\nSet-Cookie: x=1`,
    'x'.repeat(513),
  ]) {
    assert.equal(accountCookie.read(jar({ account_session: bad })), null, bad);
  }
  assert.equal(accountCookie.read(jar()), null);
});

test('write sets httpOnly lax thirty days and secure only on https; clear expires it', () => {
  const store = jar();
  accountCookie.write(store, SESSION, SITE);
  assert.deepEqual(store.writes[0].options, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 2592000,
    secure: true,
  });
  assert.equal(accountOptions('http://127.0.0.1:3100').secure, false);
  accountCookie.clear(store, SITE);
  assert.equal(store.writes[1].options.maxAge, 0);
  assert.equal(accountCookie.read(store), null);
});

test('withSession returns signed_out without calling the server when there is no cookie', async () => {
  let calls = 0;
  const outcome = await withSession({ cookies: jar(), siteUrl: SITE }, async () => {
    calls += 1;
    return { ok: true, status: 200 };
  });
  assert.deepEqual(outcome, { kind: 'signed_out' });
  assert.equal(calls, 0);
});

test('withSession clears the cookie on a 401 and passes everything else through', async () => {
  const store = jar({ account_session: SESSION });
  const expired = await withSession({ cookies: store, siteUrl: SITE }, async () => ({
    ok: false,
    status: 401,
    error: { details: null },
  }));
  assert.deepEqual(expired, { kind: 'signed_out' });
  assert.equal(store.get('account_session'), undefined);

  const kept = jar({ account_session: SESSION });
  const notFound = await withSession({ cookies: kept, siteUrl: SITE }, async () => ({ ok: false, status: 404 }));
  assert.equal(notFound.kind, 'answer');
  assert.equal(notFound.result.status, 404);
  assert.equal(kept.get('account_session').value, SESSION);
});

test('a wrong password on a signed-in call is not a session expiry', async () => {
  const store = jar({ account_session: SESSION });
  const outcome = await withSession({ cookies: store, siteUrl: SITE }, async () => ({
    ok: false,
    status: 401,
    error: { details: { reason: 'invalid_credentials' } },
  }));
  assert.equal(outcome.kind, 'answer');
  assert.equal(store.get('account_session').value, SESSION);
});

test('a thrown transport error is unavailable and keeps the cookie', async () => {
  const store = jar({ account_session: SESSION });
  const outcome = await withSession({ cookies: store, siteUrl: SITE }, async () => {
    throw new Error('connect ECONNREFUSED');
  });
  assert.deepEqual(outcome, { kind: 'unavailable' });
  assert.equal(store.get('account_session').value, SESSION);
});

test('clearing may fail during render without losing the signed_out answer', async () => {
  const store = jar({ account_session: SESSION });
  store.set = () => {
    throw new Error('Cookies can only be modified in a Server Action or Route Handler');
  };
  const outcome = await withSession({ cookies: store, siteUrl: SITE }, async () => ({ ok: false, status: 401 }));
  assert.deepEqual(outcome, { kind: 'signed_out' });
});

test('safeReturnPath keeps local paths and refuses everything that leaves the site', () => {
  assert.equal(safeReturnPath('/account/orders?cursor=abc', SITE), '/account/orders?cursor=abc');
  assert.equal(safeReturnPath(`${SITE}/account/addresses?x=1`, SITE), '/account/addresses?x=1');
  for (const hostile of [
    'javascript:alert(1)',
    '//evil.example.test',
    '//evil.example.test/x',
    'https://evil.example.test/x',
    'http://shop.example.test/account',
    '/\\evil.example.test',
    '/%0d%0aSet-Cookie:x=1'.replace('%0d%0a', '\r\n'),
    'account',
    '',
    undefined,
    null,
    42,
  ]) {
    assert.equal(safeReturnPath(hostile, SITE), '/account', String(hostile));
  }
  assert.equal(safeReturnPath('https://evil.example.test/x', SITE, '/'), '/');
});

import {
  PASSWORD_RULE,
  passwordRuleText,
  registerOutcome,
  resetRequestOutcome,
  signInOutcome,
  tokenOutcome,
} from '../src/lib/account.ts';

// Fixture of the host policy (packages/runtime/src/crypto/password.mjs PASSWORD_POLICY). A change there must fail this test.
const SERVER_PASSWORD_RULE = { min: 12, max: 128 };

test('the password rule text uses the numbers the server enforces', () => {
  assert.deepEqual(PASSWORD_RULE, SERVER_PASSWORD_RULE);
  assert.match(passwordRuleText(), /12 to 128/);
});

test('every sign-in 401 maps to one key whatever the reason, and a lockout is never named', () => {
  const reasons = ['invalid_credentials', 'account_locked', undefined];
  const keys = new Set(
    reasons.map((reason) => signInOutcome({ ok: false, status: 401, error: { details: reason ? { reason } : null } })),
  );
  assert.deepEqual([...keys], ['sign_in_failed']);
  assert.equal(
    signInOutcome({ ok: false, status: 403, error: { details: { reason: 'email_not_verified' } } }),
    'email_not_verified',
  );
  assert.equal(signInOutcome({ ok: false, status: 429 }), 'rate_limited');
  assert.equal(signInOutcome({ ok: false, status: 500 }), 'unavailable');
});

test('register and reset-request answer the same key for every 202', () => {
  assert.equal(registerOutcome({ ok: true, status: 202 }), 'check_email');
  assert.equal(resetRequestOutcome({ ok: true, status: 202 }), 'sent');
  assert.equal(registerOutcome({ ok: false, status: 400 }), 'check_details');
  assert.equal(resetRequestOutcome({ ok: false, status: 500 }), 'failed');
});

test('token outcomes: used, expired, unknown reasons as expired, the password rule before the token is spent', () => {
  const refused = (status, reason) => ({ ok: false, status, error: { details: reason ? { reason } : null } });
  assert.equal(tokenOutcome({ ok: true, status: 200 }, 'reset'), 'done');
  assert.equal(tokenOutcome(refused(400, 'token_used'), 'verify'), 'used');
  assert.equal(tokenOutcome(refused(400, 'token_expired'), 'reset'), 'expired');
  assert.equal(tokenOutcome(refused(400, 'something_new'), 'verify'), 'expired');
  assert.equal(tokenOutcome(refused(400, undefined), 'reset'), 'password_rule');
  assert.equal(tokenOutcome(refused(400, undefined), 'verify'), 'expired');
});
