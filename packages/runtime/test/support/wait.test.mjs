import assert from 'node:assert/strict';
import test from 'node:test';
import { waitFor, waitForTicks } from './wait.mjs';

test('waitFor returns the first truthy value near the poll interval', async () => {
  let calls = 0;
  const started = Date.now();
  const value = await waitFor(
    () => {
      calls += 1;
      return calls >= 3 ? 'ready' : false;
    },
    { timeout: 1000, interval: 10, description: 'third call' },
  );
  const elapsed = Date.now() - started;
  assert.equal(value, 'ready');
  assert.ok(elapsed < 200, `expected ~20ms, got ${elapsed}ms`);
});

test('waitFor rejects with description and timeout when predicate stays falsy', async () => {
  await assert.rejects(
    () => waitFor(() => false, { timeout: 40, interval: 10, description: 'never' }),
    (error) => {
      assert.match(String(error.message), /waitFor timed out after 40 ms: never/);
      return true;
    },
  );
});

test('waitFor swallows predicate errors unless rethrow is set', async () => {
  let calls = 0;
  const value = await waitFor(
    () => {
      calls += 1;
      if (calls < 3) throw new Error('transient');
      return 'ok';
    },
    { timeout: 500, interval: 10 },
  );
  assert.equal(value, 'ok');

  await assert.rejects(
    () =>
      waitFor(
        () => {
          throw new Error('boom');
        },
        { timeout: 30, interval: 5, rethrow: true, description: 'rethrow' },
      ),
    /boom/,
  );
});

test('waitForTicks resolves once the counter advances by n', async () => {
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 15);
  try {
    await waitForTicks(() => ticks, 2, { timeout: 500, interval: 5 });
    assert.ok(ticks >= 2);
  } finally {
    clearInterval(timer);
  }
});

test('waitFor(fn, ms) still treats a number second argument as timeout', async () => {
  await assert.rejects(() => waitFor(() => false, 35), /waitFor timed out after 35 ms/);
});
