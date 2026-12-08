import assert from 'node:assert/strict';
import test from 'node:test';
import { brand } from '#contracts/brand';
import { routes } from '../../src/admin-api/probe.routes.mjs';
import { adminSession, boot } from '../kernel/helpers.mjs';

test('probe route is public with a health reason', () => {
  assert.equal(routes.length, 1);
  assert.equal(routes[0].method, 'GET');
  assert.equal(routes[0].path, '/api/admin/probe');
  assert.equal(routes[0].policy.public, true);
  assert.match(routes[0].policy.reason, /^health:/);
});

test('anonymous probe returns the fixed five-key shape with wildcard CORS', async (t) => {
  const h = await boot(t, {});
  const before = await h.call('GET', '/api/admin/probe');
  assert.equal(before.status, 200);
  const beforeBody = await before.json();
  assert.deepEqual(Object.keys(beforeBody).sort(), [
    'api_version',
    'origin_allowed',
    'product',
    'setup_complete',
    'supported_versions',
  ]);
  assert.equal(beforeBody.product, brand.slug);
  assert.equal(beforeBody.api_version, '0');
  assert.deepEqual(beforeBody.supported_versions, ['0']);
  assert.equal(beforeBody.origin_allowed, false);
  assert.equal(beforeBody.setup_complete, false);
  assert.equal(before.headers.get('access-control-allow-origin'), '*');
  assert.equal(before.headers.get('access-control-allow-credentials'), null);
  assert.equal(before.headers.get('cache-control'), 'no-store');
  assert.equal(JSON.stringify(beforeBody).includes('plugin'), false);
  assert.equal(JSON.stringify(beforeBody).includes('user'), false);

  await adminSession(h);
  const after = await h.call('GET', '/api/admin/probe');
  assert.equal(after.status, 200);
  const afterBody = await after.json();
  assert.equal(afterBody.setup_complete, true);
  assert.equal(afterBody.origin_allowed, false);
});

test('probe origin_allowed is false when Origin is absent or unlisted', async (t) => {
  const h = await boot(t, {});
  const missing = await h.call('GET', '/api/admin/probe');
  assert.equal((await missing.json()).origin_allowed, false);

  const foreign = await h.call('GET', '/api/admin/probe', {
    headers: { origin: 'https://evil.example.test' },
  });
  assert.equal((await foreign.json()).origin_allowed, false);
});
