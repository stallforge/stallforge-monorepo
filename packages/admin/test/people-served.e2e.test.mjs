import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { adminSession, boot } from '../../runtime/test/kernel/helpers.mjs';
import { applyRefusal, buildMatrix, cellOf, selfLockout, toggle } from '../src/pages/roles/matrix.ts';
import { PLATFORM_ONLY } from '../src/pages/roles/platform-only.ts';

const json = async (res) => ({ status: res.status, body: await res.json().catch(() => null) });

test('an administrator edits a role and a platform-only policy is refused on assignment', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const api = async (method, route, body) =>
    json(
      await h.call(method, route, {
        body,
        token,
        headers: { 'idempotency-key': randomUUID() },
      }),
    );

  const created = await api('POST', '/api/roles', {
    name: 'support-desk',
    description: '',
    policies: ['setting:read'],
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  const saved = await api('PUT', `/api/roles/${id}`, {
    name: 'support-desk',
    description: '',
    policies: ['setting:read', 'setting:write'],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual((await api('GET', `/api/roles/${id}`)).body.policies.sort(), ['setting:read', 'setting:write']);

  const installer = await api('POST', '/api/roles', {
    name: 'installer-role',
    description: '',
    policies: ['plugin:install'],
  });
  assert.equal(installer.status, 201, JSON.stringify(installer.body));
  const user = await api('POST', '/api/users', {
    email: 'ops-platform@example.test',
    display_name: 'Ops',
    role_ids: [],
  });
  assert.equal(user.status, 201, JSON.stringify(user.body));
  const refused = await api('POST', `/api/users/${user.body.user.id}/assignments`, {
    role_id: installer.body.id,
    tenant_id: 'tenant-a',
    store_id: null,
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error?.code ?? refused.body.code, 'conflict');
  assert.match(JSON.stringify(refused.body), /plugin:install/);

  const policies = await api('GET', '/api/policies');
  assert.equal(policies.status, 200);
  const matrix = buildMatrix({
    policies: policies.body,
    roles: [installer.body],
    platformOnly: new Set(PLATFORM_ONLY),
    canEditPlatformOnly: true,
  });
  const withError = applyRefusal(toggle(matrix, installer.body.id, 'plugin:install'), installer.body.id, {
    code: 'conflict',
    message: refused.body.error?.message ?? refused.body.message ?? 'plugin:install',
    details: refused.body.error?.details,
  });
  assert.match(cellOf(withError, installer.body.id, 'plugin', 'install').error ?? '', /plugin:install/);
});

test('removing the caller own role access is refused by the server when called directly', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const send = async (method, route, body, as = token) =>
    json(
      await h.call(method, route, {
        body,
        token: as,
        headers: { 'idempotency-key': randomUUID() },
      }),
    );

  const role = await send('POST', '/api/roles', {
    name: 'role-editors',
    description: '',
    policies: ['role:read', 'role:write'],
  });
  assert.equal(role.status, 201, JSON.stringify(role.body));
  const roleId = role.body.id;
  const made = await send('POST', '/api/users', {
    email: 'editor-lock@example.test',
    display_name: 'Editor',
    role_ids: [roleId],
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const signedIn = await json(
    await h.call('POST', '/api/auth/sign-in', {
      body: { email: 'editor-lock@example.test', password: made.body.one_time_password, mode: 'bearer' },
    }),
  );
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  const refused = await send(
    'PUT',
    `/api/roles/${roleId}`,
    { name: 'role-editors', description: '', policies: ['role:read'] },
    signedIn.body.token,
  );
  assert.equal(refused.status, 409, JSON.stringify(refused.body));

  const matrix = buildMatrix({
    policies: {
      owners: [{ owner: 'core', resources: [{ resource: 'role', operations: ['read', 'write'] }] }],
    },
    roles: [
      { id: roleId, name: 'role-editors', description: '', is_system: false, policies: ['role:read', 'role:write'] },
    ],
  });
  const locked = selfLockout(toggle(matrix, roleId, 'role:write'), { roleIds: [roleId] }, ['role:read', 'role:write']);
  assert.equal(locked.lockedOut, true);
});

test('creating a user shows the one-time password once and no list ever carries it', async (t) => {
  const h = await boot(t);
  const { token } = await adminSession(h);
  const key = randomUUID();
  const made = await json(
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': key },
      body: { email: 'new-once@example.test', display_name: 'New', role_ids: [] },
    }),
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(typeof made.body.one_time_password, 'string');
  const replay = await json(
    await h.call('POST', '/api/users', {
      token,
      headers: { 'idempotency-key': key },
      body: { email: 'new-once@example.test', display_name: 'New', role_ids: [] },
    }),
  );
  assert.equal(replay.body.one_time_password, undefined);
  const list = JSON.stringify((await json(await h.call('GET', '/api/users', { token }))).body);
  assert.equal(list.includes(made.body.one_time_password), false);
  assert.equal(/password/i.test(list), false);
});
