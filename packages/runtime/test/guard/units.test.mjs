// The guard, the loop sampler and the timer watch on their own, with the real SDK guard and real timers. The sampler test gives
// the sampler a clock because a real stall would need the process to wait.
import assert from 'node:assert/strict';
import test from 'node:test';
import { promisify } from 'node:util';
import { createKernelGuard } from '../../src/guard/index.mjs';
import { createLoopWatch } from '../../src/guard/loop-watch.mjs';
import { createTimerWatch } from '../../src/guard/timer-watch.mjs';

const limits = { timeoutMs: 100, blockMs: 40, breakerThreshold: 3, disposeMs: 1000 };
const flush = () => new Promise((resolve) => setImmediate(resolve));
const code = (promise) =>
  promise.then(
    () => null,
    (error) => error.code,
  );
const quiet = { warn() {}, error() {}, info() {} };
const make = (extra = {}) => {
  const opened = [];
  const guard = createKernelGuard({
    limits,
    loop: false,
    log: quiet,
    onOpen: (plugin, reason) => opened.push([plugin, reason]),
    ...extra,
  });
  return { guard, opened };
};

test('three synchronous throws open the breaker once, later calls are refused without running, and reset closes it', async () => {
  const { guard, opened } = make();
  let ran = 0;
  for (let i = 0; i < 3; i += 1)
    assert.equal(
      await code(
        guard.run('p', 'handler x', () => {
          ran += 1;
          throw new Error('boom');
        }),
      ),
      undefined,
    );
  await flush();
  assert.deepEqual(opened, [['p', 'throw']]);
  assert.equal(guard.isOpen('p'), true);
  assert.equal(
    await code(
      guard.run('p', 'handler x', () => {
        ran += 1;
      }),
    ),
    'unavailable',
  );
  assert.equal(ran, 3);
  assert.deepEqual(
    guard.states().map((s) => [s.plugin, s.state, s.reason]),
    [['p', 'open', 'throw']],
  );
  guard.reset('p');
  assert.equal(guard.isOpen('p'), false);
  assert.equal(await guard.run('p', 'handler x', async () => 7), 7);
});

test('domain answers from the closed list never count, a plain failure and a timeout do', async () => {
  const { guard, opened } = make();
  for (let i = 0; i < 10; i += 1)
    assert.equal(
      await code(
        guard.run('d', 'h', async () => {
          throw Object.assign(new Error('taken'), { code: 'conflict' });
        }),
      ),
      'conflict',
    );
  assert.equal(guard.snapshot('d').failures, 0);
  for (let i = 0; i < 3; i += 1)
    assert.equal(await code(guard.run('t', 'h', () => new Promise(() => {}))), 'handler_failed');
  await flush();
  assert.deepEqual(opened, [['t', 'timeout']]);
  for (let i = 0; i < 3; i += 1)
    await code(
      guard.run('f', 'h', async () => {
        throw new Error('plain');
      }),
    );
  await flush();
  assert.deepEqual(opened.at(-1), ['f', 'failure']);
});

test('a synchronous part over the block limit opens the breaker at once and the call still completes', async () => {
  const { guard, opened } = make();
  const value = await guard.run('b', 'h', () => {
    const end = Date.now() + 80;
    while (Date.now() < end);
    return 'done';
  });
  await flush();
  assert.equal(value, 'done');
  assert.deepEqual(opened, [['b', 'blocked']]);
});

test('an inferred stall needs one candidate and a long or repeated stall; several candidates are only logged', async () => {
  const logged = [];
  const { guard, opened } = make({ log: { warn: (event) => logged.push(event), error() {} } });
  assert.equal(guard.attribute(['a', 'b'], 900), false);
  assert.equal(guard.attribute(['a'], 100), false);
  assert.equal(guard.isOpen('a'), false);
  assert.equal(guard.attribute(['a'], 100), true);
  assert.equal(guard.attribute(['q'], 200), true);
  assert.equal(guard.attribute(['q'], 200), false);
  await flush();
  assert.deepEqual(opened.map(([plugin, reason]) => `${plugin}:${reason}`).sort(), ['a:blocked', 'q:blocked']);
  assert.ok(logged.includes('loop_stall_unattributed') && logged.includes('loop_stall_suspected'));
  assert.equal(await code(guard.run('q', 'h', async () => 1)), 'unavailable');
  guard.reset('q');
  assert.equal(await guard.run('q', 'h', async () => 1), 1);
});

test('the sampler reports a late tick with the plugins touched since the last tick', () => {
  let clock = 0;
  const stalls = [];
  const watch = createLoopWatch({
    blockMs: 40,
    intervalMs: 25,
    now: () => clock,
    active: () => ['a'],
    onStall: (names, ms) => stalls.push([names, ms]),
  });
  watch.start();
  clock = 26;
  watch.tick();
  clock = 52;
  watch.tick();
  assert.deepEqual(stalls, []);
  clock = 52 + 25 + 60;
  watch.tick();
  assert.deepEqual(stalls, [[['a'], 60]]);
  watch.stop();
});

test('the timer watch sees timers made inside plugin code only, untracks fired and cleared ones, reaps leftovers and restores the globals', async () => {
  const original = [globalThis.setTimeout, globalThis.setInterval, globalThis.clearTimeout, globalThis.clearInterval];
  const watch = createTimerWatch();
  watch.install();
  watch.install();
  const outside = setTimeout(() => {}, 5000);
  clearTimeout(outside);
  assert.equal(watch.count('p'), 0);
  let interval;
  let pending;
  let fired = false;
  watch.runAs('p', () => {
    interval = setInterval(() => {}, 1000);
    pending = setTimeout(() => {}, 5000);
    setTimeout(() => {
      fired = true;
    }, 5);
  });
  assert.equal(watch.count('p'), 3);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(fired, true);
  assert.equal(watch.count('p'), 2);
  clearTimeout(pending);
  assert.equal(watch.count('p'), 1);
  assert.equal(watch.take('p'), 1);
  assert.equal(watch.count('p'), 0);
  assert.equal(watch.take('p'), 0);
  assert.ok(interval !== undefined);
  watch.uninstall();
  assert.equal(watch.installed(), true);
  assert.notEqual(globalThis.setTimeout, original[0]);
  watch.uninstall();
  assert.equal(watch.installed(), false);
  assert.deepEqual(
    [globalThis.setTimeout, globalThis.setInterval, globalThis.clearTimeout, globalThis.clearInterval],
    original,
  );
  assert.equal(await promisify(setTimeout)(1, 'ok'), 'ok');
});
