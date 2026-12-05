import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { createLifecycle } from '../../src/http/lifecycle.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { startServer } from '../../src/http/server.mjs';
import { capture } from './helpers.mjs';

test('state, single shutdown, reverse hooks and drain', async () => {
  const order = [];
  const life = createLifecycle({ drainMs: 50, hookTimeoutMs: 30 });
  assert.equal(life.state(), 'starting');
  assert.equal(life.isReady(), false);
  life.markReady();
  assert.deepEqual([life.state(), life.isReady()], ['ready', true]);

  life.addShutdownHook('first', async () => {
    order.push('first');
  });
  life.addShutdownHook('second', async () => {
    order.push('second');
  });
  life.addShutdownHook('throws', async () => {
    order.push('throws');
    throw new Error('hook boom');
  });
  life.addShutdownHook(
    'hangs',
    async () => {
      order.push('hangs');
      await new Promise(() => {});
    },
    { timeoutMs: 20 },
  );

  const done = life.track();
  assert.equal(life.inFlight(), 1);
  done();
  done();
  assert.equal(life.inFlight(), 0);

  const held = life.track();
  const shut = life.shutdown('test');
  assert.equal(life.isReady(), false);
  assert.equal(life.isShuttingDown(), true);
  await new Promise((r) => setTimeout(r, 10));
  held();
  const result = await shut;
  assert.equal(result.ok, false);
  assert.deepEqual(order, ['hangs', 'throws', 'second', 'first']);
  assert.equal(life.state(), 'stopped');
  assert.equal(await life.shutdown('again'), result);

  const drainLife = createLifecycle({ drainMs: 20, hookTimeoutMs: 10 });
  drainLife.markReady();
  drainLife.track();
  const drained = await drainLife.shutdown('drain');
  assert.equal(drained.ok, false);
});

test('real server drains an in-flight request then closes', async () => {
  const order = [];
  const life = createLifecycle({ drainMs: 2000, hookTimeoutMs: 500 });
  life.addShutdownHook('store', async () => {
    order.push('store');
  });
  life.addShutdownHook('plugin', async () => {
    order.push('plugin');
  });
  const log = capture();
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    logger: log.logger,
    lifecycle: life,
  });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let entered;
  const enteredGate = new Promise((resolve) => {
    entered = resolve;
  });
  layer.register(
    defineRoute({
      method: 'GET',
      path: '/t/slow',
      stages: STAGES,
      policy: { public: true, reason: 'webhook: slow drain fixture for tests' },
      handler: async () => {
        entered();
        await gate;
        return { body: { ok: true } };
      },
    }),
  );
  const { server, port } = await startServer({ layer, port: 0, lifecycle: life });
  life.markReady();
  try {
    const pending = fetch(`http://127.0.0.1:${port}/t/slow`);
    await enteredGate;
    assert.ok(life.inFlight() >= 1);
    const shutting = life.shutdown('test');
    release();
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    const result = await shutting;
    assert.equal(result.ok, true);
    assert.deepEqual(order, ['plugin', 'store']);
    await assert.rejects(
      fetch(`http://127.0.0.1:${port}/t/slow`).catch((e) => {
        throw e;
      }),
      Error,
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
