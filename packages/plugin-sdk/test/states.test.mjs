import assert from 'node:assert/strict';
import test from 'node:test';
import { METHODS } from '../src/facade.mjs';
import { loadPlugin, unloadPlugin } from '../src/loader.mjs';
import { SDK_SURFACE } from '../src/surface.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const orderStates = {
  order: {
    add: ['pending', 'paid', 'cancelled'],
    transitions: [
      { from: 'pending', to: 'paid' },
      { from: 'pending', to: 'cancelled' },
    ],
  },
};

const extraStates = {
  order: {
    add: ['fulfilled', 'paid'],
    transitions: [
      { from: 'paid', to: 'fulfilled' },
      { from: 'pending', to: 'paid' },
    ],
  },
};

async function openPair() {
  const fixture = createFixture();
  const orders = await loadPlugin({
    dir: makePluginDir({
      manifest: baseManifest({ name: 'orders', capabilities: [], states: orderStates }),
    }),
    ...fixture,
  });
  assert.equal(orders.state, 'active', orders.errors.join('; '));
  const extras = await loadPlugin({
    dir: makePluginDir({
      manifest: baseManifest({ name: 'extras', capabilities: [], states: extraStates }),
    }),
    ...fixture,
  });
  assert.equal(extras.state, 'active', extras.errors.join('; '));
  return { ...fixture, orders, extras, sdk: orders.plugin.sdk };
}

test('METHODS names states.list and states.check with no capability, and the surface lists them', () => {
  assert.equal(METHODS['states.list'], null);
  assert.equal(METHODS['states.check'], null);
  const ids = SDK_SURFACE.map((item) => item.id);
  assert.ok(ids.includes('sdk:states.list'));
  assert.ok(ids.includes('sdk:states.check'));
});

test('list and check answer from loaded manifests with no capability declared', async () => {
  const { sdk } = await openPair();
  assert.deepEqual(Object.keys(sdk.states).sort(), ['check', 'list']);
  assert.deepEqual(await sdk.states.list('order'), {
    states: ['cancelled', 'fulfilled', 'paid', 'pending'],
    transitions: [
      { from: 'paid', to: 'fulfilled' },
      { from: 'pending', to: 'cancelled' },
      { from: 'pending', to: 'paid' },
    ],
  });
  assert.deepEqual(await sdk.states.check({ dimension: 'order', from: 'pending', to: 'paid' }), {
    allowed: true,
  });
  await assert.rejects(
    () => sdk.states.check({ dimension: 'order', from: 'paid', to: 'cancelled' }),
    (error) =>
      error.code === 'conflict' &&
      error.details.from === 'paid' &&
      Array.isArray(error.details.allowed) &&
      error.details.allowed.includes('fulfilled'),
  );
});

test('an unloaded plugin contributes nothing to list or check', async () => {
  const { orders, extras, host } = await openPair();
  await unloadPlugin(extras, host);
  assert.deepEqual(await orders.plugin.sdk.states.list('order'), {
    states: ['cancelled', 'paid', 'pending'],
    transitions: [
      { from: 'pending', to: 'cancelled' },
      { from: 'pending', to: 'paid' },
    ],
  });
  await assert.rejects(
    () => orders.plugin.sdk.states.check({ dimension: 'order', from: 'paid', to: 'fulfilled' }),
    (error) => error.code === 'conflict',
  );
});

test('unknown dimension is bad_input and declarations cannot be changed through the area', async () => {
  const { sdk } = await openPair();
  await assert.rejects(
    () => sdk.states.list('Order'),
    (error) => error.code === 'bad_input',
  );
  assert.equal(typeof sdk.states.set, 'undefined');
  assert.equal(typeof sdk.states.add, 'undefined');
});
