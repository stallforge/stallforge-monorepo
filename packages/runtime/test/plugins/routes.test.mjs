import assert from 'node:assert/strict';
import test from 'node:test';
import { SETUP_STAGE_PATHS } from '../../src/kernel/stage-routes.mjs';
import { routes } from '../../src/plugin-admin/plugins.routes.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootMixed } from './world.mjs';

test('every plugin route declares its policy, and approval, the capability list and reactivation need the explicit permission', () => {
  const policies = Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy]));
  assert.deepEqual(policies, {
    'GET /api/plugins': { permission: 'system:read' },
    'GET /api/plugins/:name/approval': { permission: 'plugin:install' },
    'POST /api/plugins/:name/approve': { permission: 'plugin:install' },
    'POST /api/plugins/:name/reactivate': { permission: 'plugin:install' },
    'GET /api/features': { authenticated: true },
  });
  assert.ok(routes.every((route) => route.policy !== null));
});

test('before an administrator exists the management paths answer 401, the feature path and reactivation do not answer at all', async (t) => {
  const plugin = { name: 'solo', manifest: { type: 'example', capabilities: [] }, source: pluginSource('solo') };
  const h = await bootMixed(t, { image: [plugin] });
  for (const path of ['/api/plugins', '/api/plugins/solo/approval'])
    assert.equal((await h.call('GET', path)).status, 401, path);
  assert.equal((await h.call('POST', '/api/plugins/solo/approve', { body: { capabilities: [] } })).status, 401);
  assert.equal((await h.call('GET', '/api/features')).status, 404);
  assert.equal((await h.call('POST', '/api/plugins/solo/reactivate')).status, 404);
  for (const path of ['/api/plugins', '/api/plugins/:name/approval', '/api/plugins/:name/approve'])
    assert.ok(SETUP_STAGE_PATHS.includes(path));
  const admin = await adminSession(h);
  const listed = await (await h.call('GET', '/api/plugins', { token: admin.token })).json();
  assert.deepEqual(
    listed.plugins.map((p) => [p.name, p.state, p.breaker.open]),
    [['solo', 'active', false]],
  );
});

test('reactivation through the route needs the permission, works once, is a conflict while the plugin is active, and the list shows the breaker', async (t) => {
  const plugin = {
    name: 'flaky',
    manifest: { type: 'example', capabilities: [] },
    source:
      "export const handlers = { go: () => { throw new Error('boom'); } };\nexport default { async activate() {}, async dispose() {} };\n",
  };
  const h = await bootMixed(t, { image: [plugin] });
  const admin = await adminSession(h);
  assert.equal((await h.call('POST', '/api/plugins/flaky/reactivate', { token: admin.token })).status, 409);
  await h.kernel.loader.core.deactivate('flaky', { reason: 'operator' });
  assert.equal((await h.call('POST', '/api/plugins/flaky/reactivate')).status, 401);
  const done = await h.call('POST', '/api/plugins/flaky/reactivate', { token: admin.token });
  assert.equal(done.status, 200);
  assert.equal((await done.json()).state, 'active');
  const listed = await (await h.call('GET', '/api/plugins', { token: admin.token })).json();
  assert.deepEqual(
    listed.plugins.map((p) => [p.name, p.state, p.breaker.open]),
    [['flaky', 'active', false]],
  );
});
