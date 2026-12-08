import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoutes } from '../../src/admin-api/mfa.routes.mjs';
import { decodeBase32 } from '../../src/mfa/base32.mjs';
import { hotp, stepAt } from '../../src/mfa/totp.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

test('every MFA route declares its policy', () => {
  const routes = createRoutes(() => ({}));
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies, {
    'POST /api/auth/mfa/verify': {
      public: true,
      reason: 'sign-in: the challenge token in the body is the credential',
    },
    'POST /api/mfa/totp/begin': { authenticated: true },
    'POST /api/mfa/totp/confirm': { authenticated: true },
    'GET /api/mfa': { authenticated: true },
    'POST /api/mfa/recovery-codes/regenerate': { authenticated: true },
    'DELETE /api/mfa/totp': { authenticated: true },
  });
});

test('role require-mfa needs security:write', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;
  const created = await h.call('POST', '/api/roles', {
    token,
    headers: { 'idempotency-key': 'mfa-sec-role' },
    body: { name: 'ops', description: '', policies: ['setting:read'] },
  });
  assert.equal(created.status, 201);
  const role = await created.json();

  const user = await h.call('POST', '/api/users', {
    token,
    headers: { 'idempotency-key': 'mfa-sec-user' },
    body: { email: 'ops@example.invalid', display_name: 'Ops', role_ids: [role.id] },
  });
  assert.equal(user.status, 201);
  const made = await user.json();
  const signed = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'ops@example.invalid', password: made.one_time_password, mode: 'bearer' },
  });
  assert.equal(signed.status, 200);
  const opsToken = (await signed.json()).token;

  const refused = await h.call('PUT', `/api/roles/${role.id}/require-mfa`, {
    token: opsToken,
    headers: { 'idempotency-key': 'mfa-sec-flag' },
    body: { required: true },
  });
  assert.equal(refused.status, 403);

  const begin = await h.call('POST', '/api/mfa/totp/begin', { token });
  const started = await begin.json();
  const key = decodeBase32(started.secret);
  await h.call('POST', '/api/mfa/totp/confirm', {
    token,
    body: { code: hotp(key, stepAt(Date.now())) },
  });
});
