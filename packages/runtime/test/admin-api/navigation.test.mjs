import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CORE_NAV } from '../../src/admin-api/nav/core-nav.mjs';
import { routes } from '../../src/admin-api/navigation.routes.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/admin-plugin');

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

function walkKeys(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const entry of value) walkKeys(entry, found);
    return found;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      found.add(key);
      walkKeys(child, found);
    }
  }
  return found;
}

async function bootAdminPlugin(t, { extraManifest = {} } = {}) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const base = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
  const source = fs.readFileSync(path.join(fixtureRoot, 'index.mjs'), 'utf8');
  const written = writePlugin(imageDir, 'admin-demo', {
    manifest: { ...base, ...extraManifest, name: 'admin-demo' },
    source,
  });
  fs.cpSync(path.join(fixtureRoot, 'screens'), path.join(written.dir, 'screens'), { recursive: true });
  fs.cpSync(path.join(fixtureRoot, 'admin'), path.join(written.dir, 'admin'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name: 'admin-demo',
        dir: path.join(imageDir, 'admin-demo'),
        enabled: true,
        trust: 'official',
      },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey) },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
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

test('live plugin screens appear for order:read and vanish after deactivate', async (t) => {
  const h = await bootAdminPlugin(t);
  const admin = await adminSession(h);
  const holder = await signInLimited(h, admin, {
    email: 'nav-order@example.test',
    name: 'nav-order',
    policies: ['order:read'],
  });
  const denied = await signInLimited(h, admin, {
    email: 'nav-denied@example.test',
    name: 'nav-denied',
    policies: ['setting:read'],
  });

  const withGrant = await (await h.call('GET', '/api/admin/navigation', { token: holder })).json();
  assert.ok(itemsOf(withGrant, 'sell').some((item) => item.id === 'admin-demo/orders-list'));
  assert.ok(withGrant.contributions['home.widgets'].some((item) => item.id === 'admin-demo/recent'));
  assert.ok(withGrant.contributions['plugin.pages'].some((item) => item.id === 'admin-demo/orders-page'));
  assert.equal(
    withGrant.contributions['plugin.pages'].find((item) => item.id === 'admin-demo/orders-page').kind,
    'module',
  );

  const withoutGrant = await (await h.call('GET', '/api/admin/navigation', { token: denied })).json();
  assert.equal(
    itemsOf(withoutGrant, 'sell').some((item) => item.id === 'admin-demo/orders-list'),
    false,
  );

  const keys = walkKeys(withGrant);
  assert.equal(keys.has('module'), false);
  assert.equal(keys.has('file'), false);
  assert.equal(keys.has('path'), false);

  await h.kernel.loader.core.deactivate('admin-demo', { reason: 'operator' });
  const after = await (await h.call('GET', '/api/admin/navigation', { token: holder })).json();
  assert.equal(
    itemsOf(after, 'sell').some((item) => item.id === 'admin-demo/orders-list'),
    false,
  );
  assert.equal(
    after.contributions['home.widgets'].some((item) => item.id === 'admin-demo/recent'),
    false,
  );
});

test('feature gating and operator disable drop contributions', async (t) => {
  const h = await bootAdminPlugin(t);
  const admin = await adminSession(h);

  const before = await (await h.call('GET', '/api/admin/navigation', { token: admin.token })).json();
  assert.ok(before.contributions['home.widgets'].some((item) => item.id === 'admin-demo/capture-widget'));

  const disabled = await h.call('PUT', '/api/settings/core/admin.disabled_contributions', {
    token: admin.token,
    headers: { 'idempotency-key': 'nav-disable-1' },
    body: { value: 'admin-demo/orders-list' },
  });
  assert.equal(disabled.status, 200);

  const afterDisable = await (await h.call('GET', '/api/admin/navigation', { token: admin.token })).json();
  assert.equal(
    itemsOf(afterDisable, 'sell').some((item) => item.id === 'admin-demo/orders-list'),
    false,
  );
  assert.ok(afterDisable.contributions['home.widgets'].some((item) => item.id === 'admin-demo/recent'));

  // A feature that no active plugin declares is omitted.
  const h2 = await bootAdminPlugin(t, {
    extraManifest: {
      features: [],
      screens: [
        {
          id: 'gated',
          attach_to: 'nav.sell',
          file: 'screens/orders-list.json',
          permission: 'order:read',
          title_key: 'orders.nav.gated',
          order: 50,
          feature: 'payments.capture',
        },
      ],
      admin: [],
    },
  });
  const admin2 = await adminSession(h2);
  const gated = await (await h2.call('GET', '/api/admin/navigation', { token: admin2.token })).json();
  assert.equal(
    itemsOf(gated, 'sell').some((item) => item.id === 'admin-demo/gated'),
    false,
  );
});

test('equal order sorts by plugin name then id', async (t) => {
  const h = await bootAdminPlugin(t, {
    extraManifest: {
      screens: [
        {
          id: 'beta',
          attach_to: 'nav.sell',
          file: 'screens/orders-list.json',
          permission: 'order:read',
          title_key: 'orders.nav.beta',
          order: 100,
        },
        {
          id: 'alpha',
          attach_to: 'nav.sell',
          file: 'screens/orders-list.json',
          permission: 'order:read',
          title_key: 'orders.nav.alpha',
          order: 100,
        },
      ],
      admin: [],
    },
  });
  const admin = await adminSession(h);
  const first = await (await h.call('GET', '/api/admin/navigation', { token: admin.token })).json();
  const second = await (await h.call('GET', '/api/admin/navigation', { token: admin.token })).json();
  const sell = itemsOf(first, 'sell').map((item) => item.id);
  assert.deepEqual(sell, ['admin-demo/alpha', 'admin-demo/beta']);
  assert.deepEqual(
    itemsOf(second, 'sell').map((item) => item.id),
    sell,
  );
});
