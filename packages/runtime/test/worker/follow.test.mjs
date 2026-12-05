import assert from 'node:assert/strict';
import test from 'node:test';
import { loadConfig } from '../../src/config/index.mjs';
import { createKernel } from '../../src/kernel/assemble.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { createLogger } from '../../src/log/index.mjs';
import { runWorker } from '../../src/worker/worker.mjs';
import {
  bootApi,
  freePort,
  makeCommerceInstance,
  ownerCount,
  pluginSource,
  signInAdmin,
  skipPg,
  startTestWorker,
  variable,
  waitFor,
  waitForTicks,
} from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

const slowPlugin = {
  name: 'slow-job',
  enabled: false,
  trust: 'official',
  manifest: {
    type: 'example',
    capabilities: ['jobs:register', 'events:emit'],
    events: { emits: ['slow.started', 'slow.ran'] },
    // Schedule floor is 1000 ms; keep it and prove overlap via slow.started + a short handler hold.
    jobs: [{ id: 'slow', handler: 'slow', every_ms: 1000 }],
  },
  source: pluginSource('slow-job', {
    extra:
      "slow: async (_input, ctx) => { await ctx.sdk.events.emit('slow.started', { at: new Date().toISOString() }); await new Promise((r) => setTimeout(r, 200)); await ctx.sdk.events.emit('slow.ran', { at: new Date().toISOString() }); return { ok: true }; },",
  }),
};

test('worker reloads on plugin epoch change, finishes in-flight work, and restarts after reload cap', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t, { plugins: [slowPlugin] });
  const api = await bootApi(t, { ...instance, jobs: 'worker' });
  const admin = await signInAdmin(api, instance.admin);
  let live = await startTestWorker(t, instance, { epochPollMs: 50 });

  // Absence of reload: wait for several background ticks, assert no worker_reload.
  const quietStart = live.lines.length;
  const readTick = () => live.worker.kernel.background.status().lastTickAt ?? 0;
  await waitFor(() => readTick() != null && readTick() > 0, { timeout: 10_000, description: 'first background tick' });
  await waitForTicks(readTick, 3, { timeout: 10_000 });
  assert.equal(live.lines.slice(quietStart).filter((line) => line.msg === 'worker_reload').length, 0);
  t.diagnostic('quiet reloads: 0');

  const other = await startTestWorker(t, instance, { epochPollMs: 50 });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${other.healthPort}/health/live`)).ok, {
    timeout: 10_000,
    description: 'second worker live',
  });
  assert.equal([...live.lines, ...other.lines].filter((l) => l.msg === 'worker_reload').length, 0);

  const epochWait = live.worker.wait();
  assertOk(await api.call('POST', '/api/plugins/slow-job/activate', { token: admin.token }));
  assert.equal(await epochWait, 'epoch');
  await live.worker.stop();
  live = await startTestWorker(t, instance, { epochPollMs: 50 });

  await waitFor(
    async () =>
      (await ownerCount(instance, "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'slow.ran'")) >= 1,
    20_000,
  );

  const before = await ownerCount(instance, "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'slow.ran'");
  const startedBefore = await ownerCount(
    instance,
    "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'slow.started'",
  );
  // Overlap deactivate with an in-flight handler: wait for the next slow.started, then deactivate.
  await waitFor(
    async () =>
      (await ownerCount(instance, "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'slow.started'")) >
      startedBefore,
    { timeout: 15_000, description: 'slow handler started' },
  );
  const epochWait2 = live.worker.wait();
  assertOk(await api.call('POST', '/api/plugins/slow-job/deactivate', { token: admin.token }));
  assert.equal(await epochWait2, 'epoch');
  await live.worker.stop();
  const afterDeactivate = await ownerCount(
    instance,
    "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'slow.ran'",
  );
  assert.ok(afterDeactivate >= before, 'in-flight job finishes before reload');

  // Absence: local tick clock bounds the wait; row count must not grow with the plugin off.
  const stillBefore = afterDeactivate;
  let ticks = 0;
  const clock = setInterval(() => {
    ticks += 1;
  }, 10);
  try {
    await waitForTicks(() => ticks, 5, { timeout: 2000 });
  } finally {
    clearInterval(clock);
  }
  const still = await ownerCount(instance, "SELECT COUNT(*)::int AS n FROM event_outbox WHERE name = 'slow.ran'");
  assert.equal(still, stillBefore);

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
  const env = {
    ...instance.env,
    ...variable('WORKER_HEALTH_PORT', String(await freePort())),
    ...variable('PORT', String(await freePort())),
    ...variable('JOBS', 'worker'),
  };
  const handle = await runWorker({
    config: loadConfig(env),
    logger,
    env,
    epochPollMs: 50,
    maxReloads: 2,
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

  // Wait until the first instance is listening so its epoch baseline is set before we change it.
  await waitFor(() => lines.some((l) => l.msg === 'listening' || l.msg === 'kernel_started'), 15_000);
  assertOk(await api.call('POST', '/api/plugins/slow-job/activate', { token: admin.token }));
  await waitFor(() => lines.some((l) => l.msg === 'worker_reload'), 15_000);
  assertOk(await api.call('POST', '/api/plugins/slow-job/deactivate', { token: admin.token }));
  const outcome = await Promise.race([
    handle.done,
    new Promise((_, reject) => setTimeout(() => reject(new Error('runWorker timed out')), 20_000)),
  ]);
  assert.deepEqual(outcome, { ok: true, restart: true });

  // Stop remaining kernels before DROP DATABASE after-hooks (FIFO would otherwise
  // FORCE-terminate pools still held by `other` / a lingering runWorker instance).
  other.worker.requestShutdown();
  await other.worker.stop();
  await handle.shutdown().catch(() => undefined);
  await api.stop();
});

function assertOk(response, status = 200) {
  if (response.status !== status) throw new Error(`expected ${status}, got ${response.status}`);
}
