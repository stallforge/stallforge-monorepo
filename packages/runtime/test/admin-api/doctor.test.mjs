import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoutes, routes, shapeDoctorReport } from '../../src/admin-api/doctor.routes.mjs';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLogger } from '../../src/obs/log.mjs';
import { as, call } from '../http/helpers.mjs';
import { adminSession, boot } from '../kernel/helpers.mjs';

test('doctor route declares system:read', () => {
  assert.deepEqual(Object.fromEntries(routes.map((route) => [`${route.method} ${route.path}`, route.policy])), {
    'GET /api/system/doctor': { permission: 'system:read' },
  });
});

test('shapeDoctorReport groups checks and normalizes statuses', () => {
  const shaped = shapeDoctorReport(
    {
      node: { runtime: 'node', version: '24.0.0', supported: true },
      disabled: [],
      checks: [
        { id: 'node', status: 'ok', message: 'fine' },
        { id: 'plugins', status: 'warn', message: 'one warn' },
        { id: 'master-key', status: 'fail', message: 'bad' },
        { id: 'unknown-check', status: 'weird', message: 'x' },
      ],
    },
    { generatedAt: '2026-03-01T00:00:00.000Z', cached: false },
  );
  assert.equal(shaped.groups.length, 4);
  assert.equal(
    shaped.groups.find((g) => g.id === 'runtime').checks.some((c) => c.id === 'unknown-check'),
    true,
  );
  assert.equal(shaped.groups.find((g) => g.id === 'deployment').checks[0].status, 'failed');
  assert.equal(shaped.summary.failed, 1);
  assert.equal(shaped.summary.warnings, 1);
  assert.equal(
    shaped.groups.find((g) => g.id === 'runtime').checks.find((c) => c.id === 'unknown-check').status,
    'not_checked',
  );
});

function makeDoctorLayer(services) {
  const actors = new Map([
    ['Bearer su', { id: 'su-1', type: 'staff', superuser: true }],
    ['Bearer reader', { id: 'staff-1', type: 'staff', grants: ['system:read'] }],
    ['Bearer other', { id: 'staff-2', type: 'staff', grants: ['job:read'] }],
  ]);
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: async ({ headers }) => actors.get(headers.authorization) ?? null,
    logger: createLogger({ write: () => {}, level: 'error' }),
  });
  layer.register(...createRoutes(() => services));
  return layer;
}

test('doctor HTTP answers behind system:read, caches for 10s, and never echoes the master key', async (t) => {
  const secret = 'doctor-route-secret-value-do-not-leak';
  const h = await boot(t, {});
  await adminSession(h);
  // The live kernel already has a master key; also plant the secret in config text for the assertion.
  const services = {
    config: { ...h.kernel.config, masterKey: `ktest:${Buffer.from(secret).toString('base64')}` },
    store: h.kernel.store,
    imageDir: null,
  };
  const layer = makeDoctorLayer(services);
  assert.equal((await call(layer, 'GET', '/api/system/doctor')).status, 401);
  assert.equal((await call(layer, 'GET', '/api/system/doctor', { headers: as('other') })).status, 403);

  const first = await call(layer, 'GET', '/api/system/doctor', { headers: as('reader') });
  assert.equal(first.status, 200);
  assert.equal(first.json.cached, false);
  assert.ok(Array.isArray(first.json.groups));
  assert.equal(first.json.groups.length, 4);
  assert.equal(JSON.stringify(first.json).includes(secret), false);

  const second = await call(layer, 'GET', '/api/system/doctor', { headers: as('reader') });
  assert.equal(second.status, 200);
  assert.equal(second.json.cached, true);
  assert.equal(second.json.generated_at, first.json.generated_at);

  const fresh = await call(layer, 'GET', '/api/system/doctor?fresh=true', { headers: as('su') });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.cached, false);
});

test('concurrent doctor calls share one in-flight run', async (t) => {
  const h = await boot(t, {});
  const services = { config: h.kernel.config, store: h.kernel.store, imageDir: null };
  const layer = makeDoctorLayer(services);
  const [a, b] = await Promise.all([
    call(layer, 'GET', '/api/system/doctor', { headers: as('su') }),
    call(layer, 'GET', '/api/system/doctor', { headers: as('su') }),
  ]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.json.generated_at, b.json.generated_at);
});
