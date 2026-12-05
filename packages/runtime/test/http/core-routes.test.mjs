import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLifecycle } from '../../src/http/lifecycle.mjs';
import { createLogger } from '../../src/obs/log.mjs';
import { createMetrics, loadMetricsToken } from '../../src/obs/metrics.mjs';
import { createReadiness } from '../../src/obs/readiness.mjs';
import { as, call } from './helpers.mjs';

async function build({ stage = 'system', ready = true, readiness, metricsToken, shuttingDown = false } = {}) {
  const { routes } = await import('../../src/http/core.routes.mjs');
  for (const route of routes) assert.notEqual(route.policy, null, route.id);
  const lifecycle = createLifecycle();
  if (ready) lifecycle.markReady();
  if (shuttingDown) {
    lifecycle.markReady();
    // start shutdown without waiting so isShuttingDown is true while drain runs
    void lifecycle.shutdown('test');
  }
  const metrics = createMetrics();
  metrics.counter('fixture_total', 'fixture').inc();
  const layer = createRouteLayer({
    getStage: () => stage,
    authorize: defaultAuthorize,
    authenticate: async ({ headers }) => {
      if (headers.authorization === 'Bearer su') return { id: 'su-1', type: 'staff', superuser: true };
      if (headers.authorization === 'Bearer reader') return { id: 'staff-2', type: 'staff', grants: ['system:read'] };
      if (headers.authorization === 'Bearer staff') return { id: 'staff-1', type: 'staff' };
      return null;
    },
    logger: createLogger({ write: () => {}, level: 'debug' }),
    lifecycle,
    metrics,
    services: {
      readiness: readiness ?? createReadiness(),
      metrics,
      ...(metricsToken ? { metricsToken } : {}),
    },
  });
  layer.register(...routes);
  return { layer, lifecycle, metrics, routes };
}

test('live, ready and metrics routes', async () => {
  const { layer } = await build();
  for (const stage of ['setup', 'system', 'commerce']) {
    const { layer: staged } = await build({ stage });
    assert.equal((await call(staged, 'GET', '/health/live')).status, 200);
  }
  assert.equal((await call(layer, 'GET', '/health/live')).status, 200);

  const notReady = await build({ ready: false });
  assert.equal((await call(notReady.layer, 'GET', '/health/ready')).status, 503);

  const failing = createReadiness({ timeoutMs: 30 });
  failing.add('db', async () => ({ ok: false, detail: 'down' }));
  const failLayer = await build({ readiness: failing });
  const failAnon = await call(failLayer.layer, 'GET', '/health/ready');
  assert.equal(failAnon.status, 503);
  assert.equal(failAnon.json.checks, undefined);
  const failReader = await call(failLayer.layer, 'GET', '/health/ready', { headers: as('reader') });
  assert.equal(failReader.status, 503);
  assert.deepEqual(failReader.json.checks, [{ name: 'db', ok: false, detail: 'down' }]);

  const throwing = createReadiness({ timeoutMs: 30, logger: createLogger({ write: () => {} }) });
  throwing.add('boom', async () => {
    throw new Error('secret check failure');
  });
  const throwLayer = await build({ readiness: throwing });
  const throwRes = await call(throwLayer.layer, 'GET', '/health/ready', { headers: as('reader') });
  assert.equal(throwRes.status, 503);
  assert.equal(JSON.stringify(throwRes.json).includes('secret'), false);
  assert.deepEqual(throwRes.json.checks[0], { name: 'boom', ok: false, detail: 'check failed' });

  const hanging = createReadiness({ timeoutMs: 20, logger: createLogger({ write: () => {} }) });
  hanging.add('slow', () => new Promise(() => {}));
  const hangLayer = await build({ readiness: hanging });
  assert.equal((await call(hangLayer.layer, 'GET', '/health/ready')).status, 503);

  const okReady = await call(layer, 'GET', '/health/ready');
  assert.deepEqual([okReady.status, okReady.json.status], [200, 'ready']);

  const down = await build({ shuttingDown: true });
  assert.equal((await call(down.layer, 'GET', '/health/live')).status, 200);

  assert.equal((await call(layer, 'GET', '/metrics')).status, 401);
  assert.equal((await call(layer, 'GET', '/metrics', { headers: as('staff') })).status, 403);
  const su = await call(layer, 'GET', '/metrics', { headers: as('su') });
  assert.equal(su.status, 200);
  assert.match(su.headers.get('content-type') ?? '', /text\/plain/);
  assert.equal(su.headers.get('cache-control'), 'no-store');
  assert.match(su.text, /fixture_total/);

  const dir = mkdtempSync(path.join(tmpdir(), 'core-metrics-'));
  const tokenFile = path.join(dir, 'token');
  const token = `metrics-token-${'x'.repeat(24)}`;
  writeFileSync(tokenFile, token);
  const metricsToken = await loadMetricsToken(tokenFile);
  const withToken = await build({ metricsToken });
  assert.equal(
    (await call(withToken.layer, 'GET', '/metrics', { headers: { authorization: `Bearer ${token}` } })).status,
    200,
  );
  assert.equal(
    (
      await call(withToken.layer, 'GET', '/metrics', {
        headers: { authorization: 'Bearer wrong-token-value-here!!!!' },
      })
    ).status,
    401,
  );
  const noFile = await build({});
  assert.equal(
    (await call(noFile.layer, 'GET', '/metrics', { headers: { authorization: `Bearer ${token}` } })).status,
    401,
  );
});
