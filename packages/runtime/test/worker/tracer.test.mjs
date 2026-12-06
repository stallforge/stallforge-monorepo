import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { loadConfig } from '../../src/config/index.mjs';
import { createKernel } from '../../src/kernel/assemble.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { createLogger } from '../../src/log/index.mjs';
import { startWorkerInstance } from '../../src/worker/worker.mjs';
import { makeCommerceInstance, registerTestCleanup, skipPg, variable } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = /** @type {import('node:net').AddressInfo} */ (server.address());
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
    server.on('error', reject);
  });
}

test('worker starts on commerce postgres and serves only the health port', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t);
  const healthPort = await freePort();
  const lines = [];
  const logger = createLogger({
    level: 'info',
    write: (line) => {
      try {
        lines.push(JSON.parse(line));
      } catch {
        lines.push({ text: line });
      }
    },
  });
  const config = loadConfig({
    ...instance.env,
    ...variable('WORKER_HEALTH_PORT', String(healthPort)),
    ...variable('PORT', String(await freePort())),
    ...variable('JOBS', 'worker'),
    ...variable('CACHE_POLL_MS', '1000'),
  });

  const worker = await startWorkerInstance({
    config,
    logger,
    env: instance.env,
    epochPollMs: 5000,
    makeKernel: (options) =>
      createKernel({
        ...options,
        dataDir: instance.dataDir,
        imageDir: instance.imageDir,
        dormancy: 'off',
        createLoader: (context) =>
          createKernelLoader(context, {
            network: { allowLoopback: true },
            backend: context.backend,
            hostOptions: context.hostOptions,
            scope: context.scope,
          }),
      }),
  });
  registerTestCleanup(t, async () => {
    worker.requestShutdown();
    await worker.stop();
  });

  assert.equal(worker.kernel.stage.current(), 'commerce');
  assert.equal(worker.kernel.store.kind, 'postgres');
  assert.equal(worker.kernel.address, null);
  const live = await fetch(`http://127.0.0.1:${healthPort}/health/live`);
  assert.equal(live.status, 200);
  let ready = await fetch(`http://127.0.0.1:${healthPort}/health/ready`);
  for (let i = 0; i < 40 && ready.status !== 200; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    ready = await fetch(`http://127.0.0.1:${healthPort}/health/ready`);
  }
  assert.equal(ready.status, 200);
  const root = await fetch(`http://127.0.0.1:${healthPort}/`);
  assert.equal(root.status, 404);
});
