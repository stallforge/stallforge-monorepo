import assert from 'node:assert/strict';
import test from 'node:test';
import { makeCommerceInstance, skipPg, startTestWorker, waitFor } from './helpers.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

test('worker health ready flips to 503 when backends die and recovers; live stays 200', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const instance = await makeCommerceInstance(t);
  const { worker, healthPort } = await startTestWorker(t, instance);

  await waitFor(async () => (await fetch(`http://127.0.0.1:${healthPort}/health/ready`)).status === 200, 10_000);
  assert.equal((await fetch(`http://127.0.0.1:${healthPort}/health/live`)).status, 200);

  // Stop background so last_tick_age grows past five intervals → ready 503; live stays up.
  await worker.kernel.background.stop();
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${healthPort}/health/ready`)).status === 503;
    } catch {
      return false;
    }
  }, 15_000);

  assert.equal((await fetch(`http://127.0.0.1:${healthPort}/health/live`)).status, 200);

  worker.kernel.background.start({ force: true });
  await waitFor(async () => {
    try {
      return (await fetch(`http://127.0.0.1:${healthPort}/health/ready`)).status === 200;
    } catch {
      return false;
    }
  }, 10_000);

  assert.equal((await fetch(`http://127.0.0.1:${healthPort}/health/live`)).status, 200);

  worker.requestShutdown();
  await worker.stop();
});
