import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../../src/config/index.mjs';
import { liveness, workerLiveness } from '../../src/ops/healthcheck.mjs';
import { freePort, makeCommerceInstance, skipPg, startTestWorker, variable } from '../worker/helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('healthcheck without arguments still probes the API port', async () => {
  const ok = await liveness({
    env: { ...variable('HOST', '127.0.0.1'), ...variable('PORT', '9') },
    fetchImpl: async () => ({ status: 200 }),
  });
  assert.equal(ok, true);
});

test('healthcheck worker probes the worker health port', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t);
  const { healthPort } = await startTestWorker(t, instance);
  const env = {
    ...instance.env,
    ...variable('PORT', String(await freePort())),
    ...variable('WORKER_HEALTH_PORT', String(healthPort)),
  };
  assert.equal(await workerLiveness({ env }), true);
  assert.equal(
    await workerLiveness({ env: { ...env, ...variable('WORKER_HEALTH_PORT', String(await freePort())) } }),
    false,
  );
  void loadConfig;
});
