import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { routes } from '../../src/admin-api/plugin-screens.routes.mjs';
import { clearPluginScreenCache } from '../../src/admin-api/screens/plugin-file.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/screens-plugin');

function overviewTree() {
  return JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'screens/overview.json'), 'utf8'));
}

function screensManifest(extraScreens = []) {
  const base = JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
  return {
    type: base.type,
    capabilities: base.capabilities,
    policies: base.policies,
    screens: [...base.screens, ...extraScreens],
  };
}

async function bootScreensPlugin(t, { extraScreens = [], afterWrite } = {}) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const source = fs.readFileSync(path.join(fixtureRoot, 'index.mjs'), 'utf8');
  const written = writePlugin(imageDir, 'screens-demo', {
    manifest: screensManifest(extraScreens),
    source,
  });
  fs.cpSync(path.join(fixtureRoot, 'screens'), path.join(written.dir, 'screens'), { recursive: true });
  if (afterWrite) afterWrite(written.dir);
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name: 'screens-demo',
        dir: path.join(imageDir, 'screens-demo'),
        enabled: true,
        trust: 'official',
      },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  clearPluginScreenCache();
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey) },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
}

test('plugin screen route declares an authenticated policy', () => {
  assert.deepEqual(
    routes.map((route) => [`${route.method} ${route.path}`, route.policy]),
    [['GET /api/admin/plugin-screens/:plugin/:id', { authenticated: true }]],
  );
});

test('an order:read holder receives the plugin screen; others get 403', async (t) => {
  const h = await bootScreensPlugin(t);
  const admin = await adminSession(h);

  const holderRole = await (
    await h.call('POST', '/api/roles', {
      token: admin.token,
      headers: { 'idempotency-key': 'ps-role-order' },
      body: { name: 'order-reader', description: 'reads orders', policies: ['order:read'] },
    })
  ).json();
  const holderUser = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': 'ps-user-order' },
      body: {
        email: 'order-reader@example.test',
        display_name: 'Order Reader',
        role_ids: [holderRole.id],
      },
    })
  ).json();
  const holderToken = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email: 'order-reader@example.test', password: holderUser.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;

  const otherRole = await (
    await h.call('POST', '/api/roles', {
      token: admin.token,
      headers: { 'idempotency-key': 'ps-role-other' },
      body: { name: 'screen-only', description: 'screens only', policies: ['screen:read'] },
    })
  ).json();
  const otherUser = await (
    await h.call('POST', '/api/users', {
      token: admin.token,
      headers: { 'idempotency-key': 'ps-user-other' },
      body: {
        email: 'screen-only@example.test',
        display_name: 'Screen Only',
        role_ids: [otherRole.id],
      },
    })
  ).json();
  const otherToken = (
    await (
      await h.call('POST', '/api/auth/sign-in', {
        body: { email: 'screen-only@example.test', password: otherUser.one_time_password, mode: 'bearer' },
      })
    ).json()
  ).token;

  const ok = await h.call('GET', '/api/admin/plugin-screens/screens-demo/overview', { token: holderToken });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.plugin, 'screens-demo');
  assert.equal(body.id, 'overview');
  assert.equal(body.readonly, true);
  assert.deepEqual(body.tree.component, overviewTree().component);

  const denied = await h.call('GET', '/api/admin/plugin-screens/screens-demo/overview', { token: otherToken });
  assert.equal(denied.status, 403);

  assert.equal(
    (await h.call('GET', '/api/admin/plugin-screens/screens-demo/missing', { token: holderToken })).status,
    404,
  );
});

test('a symlink escape is not found through the route', async (t) => {
  const outside = tempDir(t);
  const secret = path.join(outside, 'secret.json');
  fs.writeFileSync(secret, JSON.stringify(overviewTree()));

  const h = await bootScreensPlugin(t, {
    extraScreens: [
      {
        id: 'escaped',
        attach_to: 'home.widgets',
        file: 'screens/link.json',
        permission: 'order:read',
      },
    ],
    afterWrite: (dir) => {
      fs.symlinkSync(secret, path.join(dir, 'screens', 'link.json'));
    },
  });
  const admin = await adminSession(h);

  assert.equal(
    (await h.call('GET', '/api/admin/plugin-screens/screens-demo/escaped', { token: admin.token })).status,
    404,
  );
});

test('a parent-segment file path is not found', async (t) => {
  const { readPluginScreen } = await import('../../src/admin-api/screens/plugin-file.mjs');
  const root = tempDir(t);
  const pluginDir = path.join(root, 'screens-demo');
  fs.mkdirSync(path.join(pluginDir, 'screens'), { recursive: true });
  fs.writeFileSync(path.join(root, 'outside.json'), JSON.stringify(overviewTree()));
  const result = readPluginScreen(
    {
      name: 'screens-demo',
      dir: pluginDir,
      manifest: {
        screens: [
          {
            id: 'parent',
            attach_to: 'home.widgets',
            file: '../outside.json',
            permission: 'order:read',
          },
        ],
      },
    },
    'parent',
  );
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not_found');
});
