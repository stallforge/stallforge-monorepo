import assert from 'node:assert/strict';
import test from 'node:test';
import { createStatesArea } from '../../src/host/states.mjs';

const code = (promiseOrFn) =>
  Promise.resolve()
    .then(promiseOrFn)
    .then(
      () => null,
      (error) => error.code,
    );

function bridgeOf(entries) {
  const plugins = new Map(entries.map((entry) => [entry.name, entry]));
  return {
    list: () => [...plugins.keys()],
    isActive: (name) => plugins.get(name)?.active === true,
    manifestOf: (name) => plugins.get(name)?.manifest ?? null,
  };
}

const orders = {
  name: 'orders',
  active: true,
  manifest: {
    name: 'orders',
    states: {
      order: {
        add: ['pending', 'paid', 'cancelled'],
        transitions: [
          { from: 'pending', to: 'paid' },
          { from: 'pending', to: 'cancelled' },
        ],
      },
    },
  },
};

const extras = {
  name: 'extras',
  active: true,
  manifest: {
    name: 'extras',
    states: {
      order: {
        add: ['fulfilled', 'paid'],
        transitions: [
          { from: 'paid', to: 'fulfilled' },
          { from: 'pending', to: 'paid' },
        ],
      },
    },
  },
};

test('list returns the sorted union of add states and transition pairs from active manifests', async () => {
  const area = createStatesArea({ bridge: bridgeOf([orders, extras]) });
  assert.deepEqual(await area.call('caller', 'list', ['order']), {
    states: ['cancelled', 'fulfilled', 'paid', 'pending'],
    transitions: [
      { from: 'paid', to: 'fulfilled' },
      { from: 'pending', to: 'cancelled' },
      { from: 'pending', to: 'paid' },
    ],
  });
});

test('check allows a declared pair whose endpoints are in the union, and refuses otherwise', async () => {
  const area = createStatesArea({ bridge: bridgeOf([orders, extras]) });
  assert.deepEqual(await area.call('caller', 'check', [{ dimension: 'order', from: 'pending', to: 'paid' }]), {
    allowed: true,
  });
  assert.deepEqual(await area.call('caller', 'check', [{ dimension: 'order', from: 'paid', to: 'fulfilled' }]), {
    allowed: true,
  });
  await assert.rejects(
    () => area.call('caller', 'check', [{ dimension: 'order', from: 'paid', to: 'cancelled' }]),
    (error) =>
      error.code === 'conflict' &&
      error.details.from === 'paid' &&
      error.details.to === 'cancelled' &&
      Array.isArray(error.details.allowed) &&
      error.details.allowed.includes('fulfilled'),
  );
  await assert.rejects(
    () => area.call('caller', 'check', [{ dimension: 'order', from: 'missing', to: 'paid' }]),
    (error) => error.code === 'conflict' && Array.isArray(error.details.allowed),
  );
});

test('an inactive plugin contributes no states or transitions', async () => {
  const area = createStatesArea({
    bridge: bridgeOf([orders, { ...extras, active: false }]),
  });
  assert.deepEqual(await area.call('caller', 'list', ['order']), {
    states: ['cancelled', 'paid', 'pending'],
    transitions: [
      { from: 'pending', to: 'cancelled' },
      { from: 'pending', to: 'paid' },
    ],
  });
  assert.equal(
    await code(() => area.call('caller', 'check', [{ dimension: 'order', from: 'paid', to: 'fulfilled' }])),
    'conflict',
  );
});

test('an unknown dimension name is bad_input and there is no write path', async () => {
  const area = createStatesArea({ bridge: bridgeOf([orders]) });
  assert.equal(await code(() => area.call('caller', 'list', ['Order'])), 'bad_input');
  assert.equal(await code(() => area.call('caller', 'list', [''])), 'bad_input');
  assert.equal(
    await code(() => area.call('caller', 'check', [{ dimension: '!!!', from: 'pending', to: 'paid' }])),
    'bad_input',
  );
  assert.equal(await code(() => area.call('caller', 'set', [{ dimension: 'order', add: ['x'] }])), 'unknown_method');
});
