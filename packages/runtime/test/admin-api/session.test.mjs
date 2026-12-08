import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/admin-api/session.routes.mjs';
import { CORE_POLICIES } from '../../src/rbac/policies.mjs';
import { adminSession, boot } from '../kernel/helpers.mjs';

test('session route requires authentication', () => {
  assert.deepEqual(
    routes.map((route) => [`${route.method} ${route.path}`, route.policy]),
    [['GET /api/admin/session', { authenticated: true }]],
  );
});

test('anonymous session call is 401; superuser gets identity and full core policies', async (t) => {
  const h = await boot(t, {});
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/api/admin/session')).status, 401);

  const response = await h.call('GET', '/api/admin/session', { token: admin.token });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.identity.email, admin.email);
  assert.equal(typeof body.identity.id, 'string');
  assert.equal(typeof body.identity.display_name, 'string');
  assert.equal(typeof body.address, 'string');
  assert.equal(body.superuser, true);
  assert.ok(body.roles.includes('superuser'));
  assert.deepEqual(body.permissions, [...CORE_POLICIES].sort());
  assert.deepEqual(body.mfa, { enrolled: false, required: false, limited: false });
  assert.equal(typeof body.session.expires_at, 'string');
  assert.ok(body.store.name === null || typeof body.store.name === 'string');
});

test('limited staff see only their grants and superuser false', async (t) => {
  const h = await boot(t, {});
  const admin = await adminSession(h);
  const role = await (
    await h.call('POST', '/api/roles', {
      token: admin.token,
      headers: { 'idempotency-key': 'session-role-setting' },
      body: { name: 'setting-reader', description: 'reads settings', policies: ['setting:read'] },
    })
  ).json();
  const user = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': 'session-user-setting' },
      body: {
        email: 'setting-reader@example.test',
        display_name: 'Setting Reader',
        role_ids: [role.id],
      },
    })
  ).json();
  const token = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email: 'setting-reader@example.test', password: user.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;

  const body = await (await h.call('GET', '/api/admin/session', { token })).json();
  assert.equal(body.superuser, false);
  assert.deepEqual(body.permissions, ['setting:read']);
  assert.deepEqual(body.roles, ['setting-reader']);
  assert.deepEqual(body.mfa, { enrolled: false, required: false, limited: false });
});
