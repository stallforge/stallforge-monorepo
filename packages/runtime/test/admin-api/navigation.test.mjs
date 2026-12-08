import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_NAV } from '../../src/admin-api/nav/core-nav.mjs';
import { routes } from '../../src/admin-api/navigation.routes.mjs';
import { adminSession, boot } from '../kernel/helpers.mjs';

async function signInLimited(h, admin, { email, name, policies }) {
  const role = await (
    await h.call('POST', '/api/roles', {
      token: admin.token,
      headers: { 'idempotency-key': `nav-role-${name}` },
      body: { name, description: name, policies },
    })
  ).json();
  const user = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': `nav-user-${name}` },
      body: { email, display_name: name, role_ids: [role.id] },
    })
  ).json();
  return (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email, password: user.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;
}

function itemsOf(body, groupId) {
  return body.groups.find((group) => group.id === groupId)?.items ?? [];
}

test('navigation route requires authentication', () => {
  assert.deepEqual(
    routes.map((route) => [`${route.method} ${route.path}`, route.policy]),
    [['GET /api/admin/navigation', { authenticated: true }]],
  );
});

test('anonymous navigation call is 401', async (t) => {
  const h = await boot(t, {});
  await adminSession(h);
  assert.equal((await h.call('GET', '/api/admin/navigation')).status, 401);
});

test('superuser sees every core item in documented order', async (t) => {
  const h = await boot(t, {});
  const admin = await adminSession(h);
  const response = await h.call('GET', '/api/admin/navigation', { token: admin.token });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.version, 1);
  const home = itemsOf(body, 'home');
  const platform = itemsOf(body, 'platform');
  assert.equal(home.length, 1);
  assert.equal(home[0].id, 'core.home');
  assert.deepEqual(
    platform.map((item) => item.id),
    CORE_NAV.filter((entry) => entry.group === 'platform').map((entry) => entry.id),
  );
  for (const item of [...home, ...platform]) {
    assert.ok('permission' in item);
    assert.equal(typeof item.route, 'string');
  }
  assert.ok(Array.isArray(body.contributions['home.widgets']));
});

test('setting:read holder sees Home and Settings only among core groups', async (t) => {
  const h = await boot(t, {});
  const admin = await adminSession(h);
  const token = await signInLimited(h, admin, {
    email: 'nav-setting@example.test',
    name: 'nav-setting',
    policies: ['setting:read'],
  });
  const body = await (await h.call('GET', '/api/admin/navigation', { token })).json();
  assert.deepEqual(
    body.groups.map((group) => group.id),
    ['home', 'platform'],
  );
  assert.deepEqual(
    itemsOf(body, 'platform').map((item) => item.id),
    ['core.settings'],
  );
});

test('actor with no grants sees only Home', async (t) => {
  const h = await boot(t, {});
  const admin = await adminSession(h);
  const user = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': 'nav-user-empty' },
      body: {
        email: 'nav-empty@example.test',
        display_name: 'Nav Empty',
        role_ids: [],
      },
    })
  ).json();
  const token = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email: 'nav-empty@example.test', password: user.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;
  const body = await (await h.call('GET', '/api/admin/navigation', { token })).json();
  assert.deepEqual(
    body.groups.map((group) => group.id),
    ['home'],
  );
  assert.deepEqual(
    itemsOf(body, 'home').map((item) => item.id),
    ['core.home'],
  );
});
