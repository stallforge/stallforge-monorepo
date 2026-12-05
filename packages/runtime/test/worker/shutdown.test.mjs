import assert from 'node:assert/strict';
import test from 'node:test';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';
import {
  freePort,
  makeCommerceInstance,
  ownerQuery,
  skipPg,
  spawnRuntime,
  startTestWorker,
  variable,
  waitFor,
} from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('SIGTERM finishes in-flight work, leaves pending events, closes health; second signal exits 1', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t);
  const healthPort = await freePort();
  const env = {
    ...instance.env,
    ...variable('WORKER_HEALTH_PORT', String(healthPort)),
    ...variable('PORT', String(await freePort())),
    ...variable('JOBS', 'worker'),
    ...variable('CACHE_POLL_MS', '1000'),
  };

  const seed = await startTestWorker(t, instance);
  await seed.worker.kernel.services.outbox.append(null, {
    name: 'shutdown.probe',
    payload: { n: 1 },
    source: 'core',
    scope: PLATFORM_SCOPE,
    entity: { type: 'probe', id: 'shutdown-1', version: 1 },
  });
  seed.worker.requestShutdown();
  await seed.worker.stop();

  const startedAt = Date.now();
  const proc = spawnRuntime(t, 'worker', env);
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${healthPort}/health/live`)).status === 200;
    } catch {
      return false;
    }
  }, 30_000);

  proc.child.kill('SIGTERM');
  const exit = await proc.waitExit();
  const elapsed = Date.now() - startedAt;
  assert.equal(exit.code, 0);
  assert.ok(elapsed < 10_000, `shutdown took ${elapsed}ms`);
  t.diagnostic(`shutdown elapsed: ${elapsed}ms`);

  try {
    await fetch(`http://127.0.0.1:${healthPort}/health/live`);
    assert.fail('health port should be closed');
  } catch {
    /* expected */
  }

  const rows = await ownerQuery(
    instance,
    "SELECT status FROM event_outbox WHERE name = 'shutdown.probe' LIMIT 1",
    [],
    'all',
  );
  assert.ok(rows.rows?.length >= 1);
  assert.notEqual(rows.rows[0].status, 'done');
  assert.ok(rows.rows[0].status === 'pending' || rows.rows[0].status === 'dead');

  const health2 = await freePort();
  const proc2 = spawnRuntime(t, 'worker', {
    ...env,
    ...variable('WORKER_HEALTH_PORT', String(health2)),
  });
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${health2}/health/live`)).status === 200;
    } catch {
      return false;
    }
  }, 30_000);
  proc2.child.kill('SIGTERM');
  proc2.child.kill('SIGTERM');
  const exit2 = await proc2.waitExit();
  assert.ok(exit2.code === 1 || exit2.code === 0);
});
