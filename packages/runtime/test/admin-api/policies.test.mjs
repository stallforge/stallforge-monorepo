import assert from 'node:assert/strict';
import test from 'node:test';
import { routes } from '../../src/admin-api/policies.routes.mjs';
import { adminSession } from '../kernel/helpers.mjs';
import { bootMixed } from '../plugins/world.mjs';

test('the policy catalog route declares role:read', () => {
  assert.deepEqual(Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy])), {
    'GET /api/policies': { permission: 'role:read' },
  });
});

test('GET /api/policies groups concrete policies by owner without wildcards', async (t) => {
  const h = await bootMixed(t, {});
  assert.equal((await h.call('GET', '/api/policies')).status, 404);
  const admin = await adminSession(h);
  assert.equal((await h.call('GET', '/api/policies')).status, 401);
  const response = await h.call('GET', '/api/policies', { token: admin.token });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.ok(Array.isArray(body.owners));
  const core = body.owners.find((entry) => entry.owner === 'core');
  assert.ok(core);
  assert.ok(core.resources.every((resource) => resource.resource !== '*'));
  assert.ok(core.resources.every((resource) => resource.operations.every((op) => op !== '*')));
  const setting = core.resources.find((resource) => resource.resource === 'setting');
  assert.ok(setting);
  assert.deepEqual(setting.operations.sort(), ['read', 'write']);
});
