import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { installSignalHandlers } from '../../src/kernel/signals.mjs';

const quiet = { info() {}, warn() {}, error() {} };
const fakeProcess = () => {
  const proc = new EventEmitter();
  proc.exits = [];
  proc.exit = (code) => {
    proc.exits.push(code);
  };
  return proc;
};
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the first signal shuts down once and exits 0', async () => {
  const proc = fakeProcess();
  let calls = 0;
  const shutdown = async () => {
    calls += 1;
    return { ok: true };
  };
  installSignalHandlers({ shutdown, logger: quiet, proc });
  proc.emit('SIGTERM');
  await settle();
  assert.deepEqual(proc.exits, [0]);
  assert.equal(calls, 1);
});

test('a drain that did not finish cleanly exits 1, and so does a failing shutdown', async () => {
  const proc = fakeProcess();
  installSignalHandlers({ shutdown: async () => ({ ok: false }), logger: quiet, proc });
  proc.emit('SIGINT');
  await settle();
  const failing = fakeProcess();
  installSignalHandlers({ shutdown: async () => Promise.reject(new Error('boom')), logger: quiet, proc: failing });
  failing.emit('SIGTERM');
  await settle();
  assert.deepEqual([proc.exits, failing.exits], [[1], [1]]);
});

test('a second signal exits 1 at once while the first shutdown is still running', async () => {
  const proc = fakeProcess();
  let release;
  installSignalHandlers({
    shutdown: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    logger: quiet,
    proc,
  });
  proc.emit('SIGTERM');
  proc.emit('SIGTERM');
  assert.deepEqual(proc.exits, [1]);
  release({ ok: true });
});

test('an uncaught exception or unhandled rejection exits 1; removing the handlers detaches them', () => {
  const proc = fakeProcess();
  const remove = installSignalHandlers({ shutdown: async () => ({ ok: true }), logger: quiet, proc });
  proc.emit('uncaughtException', new Error('x'));
  proc.emit('unhandledRejection', new Error('y'));
  assert.deepEqual(proc.exits, [1, 1]);
  remove();
  for (const event of ['SIGTERM', 'SIGINT', 'uncaughtException', 'unhandledRejection'])
    assert.equal(proc.listenerCount(event), 0, event);
});
