import assert from 'node:assert/strict';
import test from 'node:test';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';
import { createConsumers } from '../../src/worker/consumers.mjs';
import { makeCommerceInstance, skipPg, startTestWorker, waitFor, waitForTicks } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('queue consumers deliver once, redeliver on throw, stop waits, and idle without handlers', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t);
  const a = await startTestWorker(t, instance);
  const b = await startTestWorker(t, instance);
  const queue = a.worker.kernel.services.queue;
  const store = a.worker.kernel.store;

  const seen = new Map();
  let failOnce = true;
  const handler = async (payload) => {
    const id = payload.id;
    seen.set(id, (seen.get(id) ?? 0) + 1);
    if (id === 'retry-me' && failOnce) {
      failOnce = false;
      throw new Error('once');
    }
  };

  a.worker.kernel.background.consumers.register('worker-test', handler, {
    leaseMs: 800,
    maxAttempts: 5,
  });
  b.worker.kernel.background.consumers.register('worker-test', handler, {
    leaseMs: 800,
    maxAttempts: 5,
  });

  for (let i = 0; i < 50; i += 1) {
    await queue.enqueue({
      queue: 'worker-test',
      scope: PLATFORM_SCOPE,
      payload: { id: `m${i}` },
      dedupe_key: `m${i}`,
    });
  }
  await queue.enqueue({
    queue: 'worker-test',
    scope: PLATFORM_SCOPE,
    payload: { id: 'retry-me' },
    dedupe_key: 'retry-me',
  });

  await waitFor(() => [...seen.keys()].filter((k) => k.startsWith('m')).length === 50, 60_000);
  for (let i = 0; i < 50; i += 1) {
    assert.equal(seen.get(`m${i}`), 1, `message m${i} handled once`);
  }
  await waitFor(() => (seen.get('retry-me') ?? 0) >= 2, 15_000);

  // stop() waits for an in-flight handler on a dedicated consumers instance.
  let released = false;
  const solo = createConsumers({ queue, store, pollMs: 50 });
  solo.register(
    'slow-q',
    async () => {
      // Short intentional hold so stop() must wait for the in-flight handler.
      await new Promise((resolve) => setTimeout(resolve, 50));
      released = true;
    },
    { leaseMs: 5000 },
  );
  solo.start();
  await queue.enqueue({ queue: 'slow-q', scope: PLATFORM_SCOPE, payload: { id: 'slow' } });
  await waitFor(async () => {
    const depth = await queue.depth({ queue: 'slow-q', scope: PLATFORM_SCOPE });
    return depth.reserved >= 1 || released;
  }, 5000);
  await solo.stop();
  assert.equal(released, true);

  // Exhausted attempts: message is dropped after maxAttempts.
  let attempts = 0;
  const drop = createConsumers({
    queue: a.worker.kernel.services.queue,
    store,
    pollMs: 50,
  });
  drop.register(
    'drop-q',
    async () => {
      attempts += 1;
      throw new Error('always');
    },
    { leaseMs: 300, maxAttempts: 2 },
  );
  drop.start();
  t.after(() => drop.stop());
  await a.worker.kernel.services.queue.enqueue({
    queue: 'drop-q',
    scope: PLATFORM_SCOPE,
    payload: { id: 'x' },
  });
  await waitFor(async () => {
    const depth = await a.worker.kernel.services.queue.depth({ queue: 'drop-q', scope: PLATFORM_SCOPE });
    return depth.ready === 0 && depth.reserved === 0 && attempts >= 2;
  }, 20_000);
  assert.ok(attempts >= 2 && attempts <= 4);

  const idle = createConsumers({ queue, store, pollMs: 50 });
  idle.start();
  // Absence of work: wait a few poll intervals via a local tick clock, then assert idle.
  let polls = 0;
  const clock = setInterval(() => {
    polls += 1;
  }, 50);
  try {
    await waitForTicks(() => polls, 3, { timeout: 2000 });
  } finally {
    clearInterval(clock);
  }
  assert.equal(idle.size, 0);
  await idle.stop();

  // Stop workers before the test ends so freshTarget's DROP DATABASE does not
  // FORCE-terminate live pools (Connection terminated on rollback on slow CI).
  await drop.stop();
  a.worker.requestShutdown();
  await a.worker.stop();
  b.worker.requestShutdown();
  await b.worker.stop();
});
