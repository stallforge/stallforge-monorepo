import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/admin-api/users.routes.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

test('every user route declares its policy', () => {
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies, {
    'GET /api/users': { permission: 'actor:read' },
    'GET /api/users/:id': { permission: 'actor:read' },
    'POST /api/users': { permission: 'actor:write' },
    'PUT /api/users/:id': { permission: 'actor:write' },
    'DELETE /api/users/:id': { permission: 'actor:write' },
    'POST /api/users/:id/assignments': { permission: 'assignment:write' },
    'DELETE /api/users/:id/assignments/:assignmentId': { permission: 'assignment:write' },
  });
});

test('staff can be created, listed, updated, assigned and removed; the one-time password stays out of storage', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;

  assert.equal((await h.call('GET', '/api/users')).status, 401);

  const support = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': 'user-role-support' },
      body: { name: 'support', description: 'reads settings', policies: ['setting:read'] },
    })
  ).json();

  const created = await h.call('POST', '/api/users', {
    token,
    headers: { 'idempotency-key': 'user-create-1' },
    body: {
      email: 'helper@example.test',
      display_name: 'Helper',
      role_ids: [support.id],
    },
  });
  assert.equal(created.status, 201);
  const first = await created.json();
  assert.equal(first.user.email, 'helper@example.test');
  assert.equal(first.user.display_name, 'Helper');
  assert.equal(first.user.type, 'staff');
  assert.equal(first.one_time_password.length, 20);
  assert.ok(first.user.roles.some((role) => role.role_id === support.id && role.scope === 'platform'));

  const dump = JSON.stringify({
    audit: await h.kernel.store.all('SELECT action, details_json FROM audit_log'),
    idem: await h.kernel.store.all('SELECT result_json FROM idempotency_keys'),
  });
  assert.equal(dump.includes(first.one_time_password), false);

  const replay = await h.call('POST', '/api/users', {
    token,
    headers: { 'idempotency-key': 'user-create-1' },
    body: {
      email: 'helper@example.test',
      display_name: 'Helper',
      role_ids: [support.id],
    },
  });
  assert.equal(replay.status, 201);
  const again = await replay.json();
  assert.equal(again.one_time_password, undefined);
  assert.equal(again.one_time_password_shown, true);
  assert.equal(again.user.id, first.user.id);

  const listed = await h.call('GET', '/api/users', { token });
  assert.equal(listed.status, 200);
  const page = await listed.json();
  assert.ok(page.users.some((user) => user.id === first.user.id));

  const one = await h.call('GET', `/api/users/${first.user.id}`, { token });
  assert.equal(one.status, 200);
  assert.equal((await one.json()).email, 'helper@example.test');

  const renamed = await h.call('PUT', `/api/users/${first.user.id}`, {
    token,
    headers: { 'idempotency-key': 'user-rename' },
    body: { display_name: 'Helper Two' },
  });
  assert.equal(renamed.status, 200);
  assert.equal((await renamed.json()).display_name, 'Helper Two');

  const signedIn = await h.call('POST', '/api/auth/sign-in', {
    body: { email: 'helper@example.test', password: first.one_time_password, mode: 'bearer' },
  });
  assert.equal(signedIn.status, 200);

  const duplicate = await h.call('POST', '/api/users', {
    token,
    headers: { 'idempotency-key': 'user-dup' },
    body: { email: 'helper@example.test', display_name: 'Other' },
  });
  assert.equal(duplicate.status, 409);

  const tooMany = await h.call('POST', '/api/users', {
    token,
    headers: { 'idempotency-key': 'user-many' },
    body: {
      email: 'many@example.test',
      display_name: 'Many',
      role_ids: Array.from({ length: 11 }, (_, i) => `role-${i}`),
    },
  });
  assert.equal(tooMany.status, 400);

  const removed = await h.call('DELETE', `/api/users/${first.user.id}`, {
    token,
    headers: { 'idempotency-key': 'user-del' },
  });
  assert.equal(removed.status, 204);
  assert.equal((await h.call('GET', `/api/users/${first.user.id}`, { token })).status, 404);
});

test('last superuser cannot be disabled, deleted or have the last assignment revoked', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;
  const me = await (await h.call('GET', '/api/users?type=staff', { token })).json();
  const owner = me.users.find((user) => user.email === admin.email);
  assert.ok(owner);
  const suAssignment = owner.roles.find((role) => role.role_name === 'superuser');
  assert.ok(suAssignment);

  const disable = await h.call('PUT', `/api/users/${owner.id}`, {
    token,
    headers: { 'idempotency-key': 'su-disable' },
    body: { status: 'disabled' },
  });
  assert.equal(disable.status, 412);

  const selfDelete = await h.call('DELETE', `/api/users/${owner.id}`, {
    token,
    headers: { 'idempotency-key': 'su-self-del' },
  });
  assert.equal(selfDelete.status, 409);

  const writerRole = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': 'su-writer-role' },
      body: {
        name: 'user-admin',
        description: 'manages actors',
        policies: ['actor:read', 'actor:write', 'assignment:write', 'role:read'],
      },
    })
  ).json();

  const other = await (
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': 'su-other' },
      body: { email: 'other@example.test', display_name: 'Other', role_ids: [writerRole.id] },
    })
  ).json();
  const otherToken = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email: 'other@example.test', password: other.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;

  const deleteLast = await h.call('DELETE', `/api/users/${owner.id}`, {
    token: otherToken,
    headers: { 'idempotency-key': 'su-del-last' },
  });
  assert.equal(deleteLast.status, 412);

  const roles = await (await h.call('GET', '/api/roles', { token })).json();
  const superRole = roles.roles.find((role) => role.is_system);
  assert.ok(superRole);
  const promoted = await h.call('POST', `/api/users/${other.user.id}/assignments`, {
    token,
    headers: { 'idempotency-key': 'su-promote' },
    body: { role_id: superRole.id },
  });
  assert.equal(promoted.status, 201);

  const revokeOwner = await h.call('DELETE', `/api/users/${owner.id}/assignments/${suAssignment.assignment_id}`, {
    token,
    headers: { 'idempotency-key': 'su-revoke-owner' },
  });
  assert.equal(revokeOwner.status, 200);

  const otherView = await (await h.call('GET', `/api/users/${other.user.id}`, { token: otherToken })).json();
  const otherSu = otherView.roles.find((role) => role.role_name === 'superuser');
  assert.ok(otherSu);
  const revokeLast = await h.call('DELETE', `/api/users/${other.user.id}/assignments/${otherSu.assignment_id}`, {
    token: otherToken,
    headers: { 'idempotency-key': 'su-revoke-last' },
  });
  assert.equal(revokeLast.status, 412);
});

test('platform-only policies cannot be assigned away from platform scope', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;
  const tenantRole = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': 'plat-role' },
      body: { name: 'tenant-ops', description: 'writes tenants', policies: ['tenant:write'] },
    })
  ).json();
  const staff = await (
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': 'plat-user' },
      body: { email: 'scoped@example.test', display_name: 'Scoped' },
    })
  ).json();

  const refused = await h.call('POST', `/api/users/${staff.user.id}/assignments`, {
    token,
    headers: { 'idempotency-key': 'plat-assign' },
    body: { role_id: tenantRole.id, tenant_id: 't1', store_id: 's1' },
  });
  assert.equal(refused.status, 409);
  assert.match(await refused.text(), /platform/i);
});
