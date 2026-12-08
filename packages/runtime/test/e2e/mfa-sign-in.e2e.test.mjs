import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeBase32 } from '../../src/mfa/base32.mjs';
import { hotp, stepAt } from '../../src/mfa/totp.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

test('password, challenge and code produce a session through the kernel', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;

  const begin = await h.call('POST', '/api/mfa/totp/begin', { token });
  assert.equal(begin.status, 200, await begin.clone().text());
  const started = await begin.json();
  const key = decodeBase32(started.secret);
  const code = hotp(key, stepAt(Date.now()));
  const confirm = await h.call('POST', '/api/mfa/totp/confirm', { token, body: { code } });
  assert.equal(confirm.status, 200, await confirm.clone().text());
  const confirmed = await confirm.json();
  assert.equal(confirmed.recovery_codes.length, 10);

  await h.call('POST', '/api/auth/sign-out', { token });

  const signed = await h.call('POST', '/api/auth/sign-in', {
    body: { email: admin.email, password: admin.password, mode: 'bearer' },
  });
  assert.equal(signed.status, 200, await signed.clone().text());
  const challengeBody = await signed.json();
  assert.equal(challengeBody.mfa_required, true);
  assert.equal(challengeBody.token, undefined);
  assert.match(challengeBody.challenge, /^[A-Za-z0-9_-]{43}$/);

  // Confirm already consumed the current step; the next step is still inside the ±1 window.
  const nextCode = hotp(key, stepAt(Date.now()) + 1);
  const verified = await h.call('POST', '/api/auth/mfa/verify', {
    body: { challenge: challengeBody.challenge, code: nextCode, mode: 'bearer' },
  });
  assert.equal(verified.status, 200, await verified.clone().text());
  const session = await verified.json();
  assert.match(session.token, /^[A-Za-z0-9_-]{43}$/);

  const dump = {
    secrets: await h.kernel.store.all('SELECT owner, name, ciphertext FROM secrets WHERE owner = ?', ['core']),
    factors: await h.kernel.store.all('SELECT * FROM mfa_factors'),
  };
  assert.ok(!JSON.stringify(dump).includes(started.secret));
});

test('a limited enrollment session upgrades in place after confirm', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;

  const roles = await (await h.call('GET', '/api/roles', { token })).json();
  const custom = await h.call('POST', '/api/roles', {
    token,
    headers: { 'idempotency-key': 'mfa-role-1' },
    body: { name: 'mfa-staff', description: 'needs mfa', policies: ['setting:read', 'actor:read'] },
  });
  assert.equal(custom.status, 201, await custom.clone().text());
  const role = await custom.json();
  const flag = await h.call('PUT', `/api/roles/${role.id}/require-mfa`, {
    token,
    headers: { 'idempotency-key': 'mfa-flag-1' },
    body: { required: true },
  });
  assert.equal(flag.status, 200, await flag.clone().text());

  const created = await h.call('POST', '/api/users', {
    token,
    headers: { 'idempotency-key': 'mfa-user-1' },
    body: {
      email: 'limited@example.invalid',
      display_name: 'Limited',
      role_ids: [role.id],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const body = await created.json();
  const password = body.one_time_password;

  const signed = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'limited@example.invalid', password, mode: 'bearer' },
  });
  assert.equal(signed.status, 200, await signed.clone().text());
  const limited = await signed.json();
  assert.equal(limited.mfa?.enroll_required, true);
  assert.match(limited.token, /^[A-Za-z0-9_-]{43}$/);

  const denied = await h.call('GET', '/api/users', { token: limited.token });
  assert.equal(denied.status, 403);

  const begin = await h.call('POST', '/api/mfa/totp/begin', { token: limited.token });
  assert.equal(begin.status, 200, await begin.clone().text());
  const started = await begin.json();
  const key = decodeBase32(started.secret);
  const code = hotp(key, stepAt(Date.now()));
  const confirm = await h.call('POST', '/api/mfa/totp/confirm', {
    token: limited.token,
    body: { code },
  });
  assert.equal(confirm.status, 200, await confirm.clone().text());
  assert.equal((await confirm.json()).session_upgraded, true);

  const allowed = await h.call('GET', '/api/users', { token: limited.token });
  assert.equal(allowed.status, 200, await allowed.clone().text());
  void roles;
});
