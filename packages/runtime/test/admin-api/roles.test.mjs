import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/admin-api/roles.routes.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

test('every role route declares its policy', () => {
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies, {
    'GET /api/roles': { permission: 'role:read' },
    'GET /api/roles/:id': { permission: 'role:read' },
    'POST /api/roles': { permission: 'role:write' },
    'PUT /api/roles/:id': { permission: 'role:write' },
    'DELETE /api/roles/:id': { permission: 'role:write' },
    'PUT /api/roles/:id/require-mfa': { permission: 'security:write' },
  });
});

test('roles can be listed, created, fetched, updated and deleted through the API', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;

  assert.equal((await h.call('GET', '/api/roles')).status, 401);

  const listed = await h.call('GET', '/api/roles', { token });
  assert.equal(listed.status, 200);
  const before = await listed.json();
  assert.ok(before.roles.some((role) => role.is_system === true));

  const created = await h.call('POST', '/api/roles', {
    token,
    headers: { 'idempotency-key': 'role-create-1' },
    body: { name: 'support', description: 'reads settings', policies: ['setting:read'] },
  });
  assert.equal(created.status, 201);
  const role = await created.json();
  assert.equal(role.name, 'support');
  assert.deepEqual(role.policies, ['setting:read']);
  assert.equal(role.user_count, 0);

  const one = await h.call('GET', `/api/roles/${role.id}`, { token });
  assert.equal(one.status, 200);
  assert.equal((await one.json()).id, role.id);

  const updated = await h.call('PUT', `/api/roles/${role.id}`, {
    token,
    headers: { 'idempotency-key': 'role-update-1' },
    body: { name: 'support', description: 'settings', policies: ['setting:read', 'setting:write'] },
  });
  assert.equal(updated.status, 200);
  assert.deepEqual((await updated.json()).policies.sort(), ['setting:read', 'setting:write']);

  const deleted = await h.call('DELETE', `/api/roles/${role.id}`, {
    token,
    headers: { 'idempotency-key': 'role-delete-1' },
  });
  assert.equal(deleted.status, 204);
  assert.equal((await h.call('GET', `/api/roles/${role.id}`, { token })).status, 404);
});

test('the superuser role cannot be edited or deleted, and unknown policies are refused', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;
  const listed = await (await h.call('GET', '/api/roles', { token })).json();
  const system = listed.roles.find((role) => role.is_system);
  assert.ok(system);

  const edit = await h.call('PUT', `/api/roles/${system.id}`, {
    token,
    headers: { 'idempotency-key': 'su-edit' },
    body: { name: 'superuser', description: 'nope', policies: ['setting:read'] },
  });
  assert.equal(edit.status, 409);

  const remove = await h.call('DELETE', `/api/roles/${system.id}`, {
    token,
    headers: { 'idempotency-key': 'su-del' },
  });
  assert.equal(remove.status, 409);

  const unknown = await h.call('POST', '/api/roles', {
    token,
    headers: { 'idempotency-key': 'bad-pol' },
    body: { name: 'bad-role', policies: ['not-a-real:thing'] },
  });
  assert.equal(unknown.status, 400);
  assert.match(await unknown.text(), /unknown policies/);
});

test('deleting a role that still has assignments is refused with the count', async (t) => {
  const h = await bootMixed(t, {});
  const admin = await adminSession(h);
  const token = admin.token;
  const created = await (
    await h.call('POST', '/api/roles', {
      token,
      headers: { 'idempotency-key': 'assigned-role' },
      body: { name: 'assigned', policies: ['setting:read'] },
    })
  ).json();
  const staff = await h.kernel.store.get(`SELECT id FROM actors WHERE actor_type = 'staff' LIMIT 1`);
  await h.kernel.rbac.tx((tx) =>
    h.kernel.rbac.actors.assign(tx, {
      actorId: staff.id,
      roleId: created.id,
      actor: { type: 'system' },
    }),
  );
  const remove = await h.call('DELETE', `/api/roles/${created.id}`, {
    token,
    headers: { 'idempotency-key': 'del-assigned' },
  });
  assert.equal(remove.status, 409);
  assert.match(await remove.text(), /1 assignment/);
});
