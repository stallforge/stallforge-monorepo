import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { defineRoute } from '../../src/http/route.mjs';
import { createAppSwap, SwapError } from '../../src/http/swap.mjs';
import { call, makeLayer } from './helpers.mjs';

function app(label, { warmStatus = 200 } = {}) {
  const routes = [
    defineRoute({
      method: 'GET',
      path: '/health/live',
      stages: ['system'],
      policy: { public: true, reason: 'health: live probe' },
      handler: async () => ({ status: warmStatus, body: { live: true, label } }),
    }),
    defineRoute({
      method: 'GET',
      path: '/who',
      stages: ['system'],
      policy: { public: true, reason: 'health: who probe' },
      handler: async () => ({ body: { label } }),
    }),
  ];
  const { layer } = makeLayer(routes);
  return { layer, routeCount: routes.length, label };
}

test('fetch before install is refused', async () => {
  const gate = createWriteGate();
  const swap = createAppSwap({ buildApp: async () => app('x'), gate });
  await assert.rejects(
    () => swap.fetch(new Request('http://localhost/who')),
    (error) => error instanceof SwapError && error.code === 'build_failed',
  );
});

test('a build failure keeps the old application, runs compensate, and lifts the gate', async () => {
  const gate = createWriteGate();
  const swap = createAppSwap({
    buildApp: async (state = {}) => {
      if (state.fail) throw new Error('boom');
      return app(state.label ?? 'ok');
    },
    gate,
  });
  await swap.install({ label: 'old' });
  let compensated = 0;
  await assert.rejects(
    () =>
      swap.replace({
        state: { fail: true },
        prepare: () => 'prepared',
        compensate: () => {
          compensated += 1;
        },
      }),
    (error) => error instanceof SwapError && error.code === 'build_failed',
  );
  assert.equal(compensated, 1);
  assert.equal(gate.isHeld(), false);
  assert.equal((await call(swap, 'GET', '/who')).json.label, 'old');
});

test('a warm-up that answers 500 keeps the old application', async () => {
  const gate = createWriteGate();
  const swap = createAppSwap({
    buildApp: async (state = {}) => app(state.label ?? 'ok', { warmStatus: state.warmStatus ?? 200 }),
    gate,
  });
  await swap.install({ label: 'old' });
  await assert.rejects(
    () => swap.replace({ state: { label: 'bad', warmStatus: 500 }, compensate: () => {} }),
    (error) => error instanceof SwapError && error.code === 'warm_failed',
  );
  assert.equal((await call(swap, 'GET', '/who')).json.label, 'old');
});

test('a drain that cannot finish refuses the swap before prepare', async () => {
  const gate = createWriteGate({ drainMs: 30 });
  const swap = createAppSwap({ buildApp: async () => app('x'), gate, drainMs: 30 });
  await swap.install();
  let prepareRan = false;
  const blocker = gate.admit({ method: 'POST', gateExempt: false });
  await assert.rejects(
    () =>
      swap.replace({
        prepare: () => {
          prepareRan = true;
        },
      }),
    (error) => error instanceof SwapError && error.code === 'drain_timeout',
  );
  assert.equal(prepareRan, false);
  assert.equal(gate.isHeld(), false);
  blocker();
});

test('a second replace during one gives busy', async () => {
  const gate = createWriteGate();
  const swap = createAppSwap({
    buildApp: async (state = {}) => app(state.label ?? 'x'),
    gate,
  });
  await swap.install({ label: 'old' });
  const first = swap.replace({
    state: { label: 'new' },
    prepare: () => new Promise((resolve) => setTimeout(resolve, 40)),
  });
  await assert.rejects(
    () => swap.replace({}),
    (error) => error instanceof SwapError && error.code === 'busy',
  );
  await first;
  assert.equal((await call(swap, 'GET', '/who')).json.label, 'new');
});

test('the gate stays closed until afterSwap finishes; afterSwap failures stay on the new app', async () => {
  const gate = createWriteGate();
  const swap = createAppSwap({
    buildApp: async (state = {}) => app(state.label ?? 'x'),
    gate,
  });
  await swap.install({ label: 'old' });
  const order = [];
  await swap.replace({
    state: { label: 'new' },
    afterSwap: async () => {
      order.push('after');
      assert.equal(gate.isHeld(), true);
    },
  });
  order.push(gate.isHeld() ? 'held' : 'open');
  assert.deepEqual(order, ['after', 'open']);

  const result = await swap.replace({
    state: { label: 'kept' },
    afterSwap: async () => {
      throw new Error('cleanup failed');
    },
  });
  assert.equal(result.after.ok, false);
  assert.equal((await call(swap, 'GET', '/who')).json.label, 'kept');
});

test('prepare errors propagate unchanged and release the gate', async () => {
  const gate = createWriteGate();
  const swap = createAppSwap({ buildApp: async () => app('x'), gate });
  await swap.install();
  await assert.rejects(
    () =>
      swap.replace({
        prepare: async () => {
          throw Object.assign(new Error('nope'), { code: 'conflict' });
        },
      }),
    (error) => error.code === 'conflict',
  );
  assert.equal(gate.isHeld(), false);
});
