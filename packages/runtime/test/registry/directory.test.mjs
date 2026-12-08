import assert from 'node:assert/strict';
import test from 'node:test';
import { SDK_VERSION } from '#sdk';
import { buildDirectory } from '../../src/registry/directory.mjs';

const now = new Date('2027-01-10T12:00:00.000Z');

function registry(id, kind = 'official') {
  return {
    id,
    kind,
    enabled: true,
    state: {
      status: 'ok',
      reason: null,
      highest_version: 12,
      index_version: 12,
      fetched_at: '2027-01-10T00:00:00.000Z',
      expires_at: '2027-01-18T00:00:00.000Z',
    },
  };
}

function plugin(name, version, sdk = `^${SDK_VERSION}`) {
  return {
    name,
    version,
    summary: `${name} summary`,
    type: 'payment',
    license: 'MIT',
    sdk,
    reviewed: true,
    capabilities: [],
    network_domains: [],
    payment_origins: { script: [], frame: [], connect: [] },
  };
}

test('compatible versions are marked ok and incompatible ones stay listed', () => {
  const indexes = new Map([
    [
      'official',
      {
        plugins: [plugin('alpha', '1.0.0', `^${SDK_VERSION}`), plugin('alpha', '0.1.0', '^9.0.0')],
      },
    ],
  ]);
  const built = buildDirectory({
    registries: [registry('official')],
    indexes,
    sdkVersion: SDK_VERSION,
    now,
  });
  assert.equal(built.entries.length, 2);
  assert.equal(built.entries[0].compat.ok, true);
  assert.equal(built.entries[1].compat.ok, false);
  assert.equal(built.entries[1].compat.reason, 'sdk_range_not_supported');
  assert.ok(String(built.entries[1].compat.detail).includes('sdk'));
});

test('entries sort by name then newest version first', () => {
  const indexes = new Map([
    [
      'official',
      {
        plugins: [plugin('beta', '1.0.0'), plugin('alpha', '1.0.0'), plugin('alpha', '2.0.0')],
      },
    ],
  ]);
  const built = buildDirectory({
    registries: [registry('official')],
    indexes,
    sdkVersion: SDK_VERSION,
    now,
  });
  assert.deepEqual(
    built.entries.map((entry) => `${entry.name}@${entry.version}`),
    ['alpha@2.0.0', 'alpha@1.0.0', 'beta@1.0.0'],
  );
});

test('the same name and version from two registries both appear', () => {
  const indexes = new Map([
    ['official', { plugins: [plugin('shared', '1.0.0')] }],
    ['added-1', { plugins: [plugin('shared', '1.0.0')] }],
  ]);
  const built = buildDirectory({
    registries: [registry('official'), registry('added-1', 'added')],
    indexes,
    sdkVersion: SDK_VERSION,
    now,
  });
  assert.equal(built.entries.length, 2);
  assert.deepEqual(built.entries.map((entry) => entry.registry_id).sort(), ['added-1', 'official']);
});

test('search and type filters narrow the answer and limit is capped', () => {
  const indexes = new Map([
    [
      'official',
      {
        plugins: [
          plugin('alpha', '1.0.0'),
          { ...plugin('beta', '1.0.0'), type: 'shipping', summary: 'ships cartons' },
          plugin('gamma', '1.0.0'),
        ],
      },
    ],
  ]);
  const byType = buildDirectory({
    registries: [registry('official')],
    indexes,
    sdkVersion: SDK_VERSION,
    now,
    type: 'shipping',
  });
  assert.equal(byType.entries.length, 1);
  assert.equal(byType.entries[0].name, 'beta');
  const bySearch = buildDirectory({
    registries: [registry('official')],
    indexes,
    sdkVersion: SDK_VERSION,
    now,
    search: 'CARTONS',
  });
  assert.equal(bySearch.entries.length, 1);
  const capped = buildDirectory({
    registries: [registry('official')],
    indexes,
    sdkVersion: SDK_VERSION,
    now,
    limit: 1,
  });
  assert.equal(capped.entries.length, 1);
});

test('installed comes from the loader map and official built-ins stay null', () => {
  const indexes = new Map([['official', { plugins: [plugin('orders', '1.0.0'), plugin('extra', '3.0.0')] }]]);
  const installed = new Map([
    ['extra', { version: '2.5.0', replaceable: true }],
    ['orders', { version: '1.0.0', replaceable: false }],
  ]);
  const built = buildDirectory({
    registries: [registry('official')],
    indexes,
    sdkVersion: SDK_VERSION,
    installed,
    now,
  });
  const orders = built.entries.find((entry) => entry.name === 'orders');
  const extra = built.entries.find((entry) => entry.name === 'extra');
  assert.equal(orders.installed, null);
  assert.deepEqual(extra.installed, { version: '2.5.0' });
});

test('expired indexes contribute no entries', () => {
  const expired = registry('official');
  expired.state.expires_at = '2027-01-01T00:00:00.000Z';
  const built = buildDirectory({
    registries: [expired],
    indexes: new Map([['official', { plugins: [plugin('alpha', '1.0.0')] }]]),
    sdkVersion: SDK_VERSION,
    now,
  });
  assert.equal(built.entries.length, 0);
  assert.equal(built.registries[0].state.note, 'stale');
});
