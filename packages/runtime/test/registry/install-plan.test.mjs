import assert from 'node:assert/strict';
import test from 'node:test';
import { SDK_VERSION } from '#sdk';
import { buildInstallPlan } from '../../src/registry/install-plan.mjs';
import { pluginEntry } from './fixtures.mjs';

const sdk = SDK_VERSION;

function index(plugins, revoked = []) {
  return { format: 1, version: 1, plugins, revoked };
}

test('a plugin with no dependencies gives one step', () => {
  const target = pluginEntry({ name: 'solo', version: '1.0.0', dependencies: [], sdk: `^${sdk}` });
  const plan = buildInstallPlan({
    directory: index([target]),
    installed: new Map(),
    target: { name: 'solo', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].name, 'solo');
  assert.equal(plan.steps[0].dependency_of, null);
});

test('an installed dependency that satisfies its range is not a step', () => {
  const dep = pluginEntry({ name: 'orders', version: '0.3.1', dependencies: [], sdk: `^${sdk}` });
  const target = pluginEntry({
    name: 'pay',
    version: '1.0.0',
    dependencies: [{ plugin: 'orders', range: '^0.3.0' }],
    sdk: `^${sdk}`,
  });
  const plan = buildInstallPlan({
    directory: index([target, dep]),
    installed: new Map([['orders', { version: '0.3.1' }]]),
    target: { name: 'pay', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.dependencies[0].state, 'installed');
});

test('a missing dependency becomes a will_install step before the target', () => {
  const dep = pluginEntry({
    name: 'tax-x',
    version: '1.0.2',
    dependencies: [],
    reviewed: true,
    capabilities: [],
    network_domains: [],
    sdk: `^${sdk}`,
  });
  const target = pluginEntry({
    name: 'pay',
    version: '1.0.0',
    dependencies: [{ plugin: 'tax-x', range: '^1.0.0' }],
    sdk: `^${sdk}`,
  });
  const plan = buildInstallPlan({
    directory: index([target, dep]),
    installed: new Map(),
    target: { name: 'pay', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, true);
  assert.deepEqual(
    plan.steps.map((step) => step.name),
    ['tax-x', 'pay'],
  );
  assert.equal(plan.dependencies[0].state, 'will_install');
  assert.equal(plan.dependencies[0].version, '1.0.2');
});

test('an installed dependency outside its range blocks with dependency_range', () => {
  const target = pluginEntry({
    name: 'pay',
    version: '1.0.0',
    dependencies: [{ plugin: 'orders', range: '^0.4.0' }],
    sdk: `^${sdk}`,
  });
  const plan = buildInstallPlan({
    directory: index([target]),
    installed: new Map([['orders', { version: '0.3.1' }]]),
    target: { name: 'pay', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.blocked.code, 'dependency_range');
});

test('no registry entry that satisfies a range blocks with dependency_missing', () => {
  const target = pluginEntry({
    name: 'pay',
    version: '1.0.0',
    dependencies: [{ plugin: 'missing-dep', range: '^1.0.0' }],
    sdk: `^${sdk}`,
  });
  const plan = buildInstallPlan({
    directory: index([target]),
    installed: new Map(),
    target: { name: 'pay', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.blocked.code, 'dependency_missing');
});

test('a dependency cycle blocks with dependency_cycle', () => {
  const a = pluginEntry({
    name: 'a-plug',
    version: '1.0.0',
    dependencies: [{ plugin: 'b-plug', range: '^1.0.0' }],
    sdk: `^${sdk}`,
  });
  const b = pluginEntry({
    name: 'b-plug',
    version: '1.0.0',
    dependencies: [{ plugin: 'a-plug', range: '^1.0.0' }],
    sdk: `^${sdk}`,
  });
  const plan = buildInstallPlan({
    directory: index([a, b]),
    installed: new Map(),
    target: { name: 'a-plug', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.blocked.code, 'dependency_cycle');
});

test('incompatible sdk blocks before any steps', () => {
  const target = pluginEntry({ name: 'old', version: '1.0.0', sdk: '^99.0.0', dependencies: [] });
  const plan = buildInstallPlan({
    directory: index([target]),
    installed: new Map(),
    target: { name: 'old', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.blocked.code, 'incompatible_sdk');
});

test('a revoked target is blocked', () => {
  const target = pluginEntry({ name: 'gone', version: '1.0.0', dependencies: [], sdk: `^${sdk}` });
  const plan = buildInstallPlan({
    directory: index([target], [{ name: 'gone', version: '1.0.0' }]),
    installed: new Map(),
    target: { name: 'gone', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.blocked.code, 'revoked');
});

test('newest compatible non-revoked dependency version is chosen', () => {
  const older = pluginEntry({ name: 'lib', version: '1.0.0', dependencies: [], sdk: `^${sdk}` });
  const newer = pluginEntry({ name: 'lib', version: '1.2.0', dependencies: [], sdk: `^${sdk}` });
  const revoked = pluginEntry({ name: 'lib', version: '1.3.0', dependencies: [], sdk: `^${sdk}` });
  const target = pluginEntry({
    name: 'app',
    version: '1.0.0',
    dependencies: [{ plugin: 'lib', range: '^1.0.0' }],
    sdk: `^${sdk}`,
  });
  const plan = buildInstallPlan({
    directory: index([target, older, newer, revoked], [{ name: 'lib', version: '1.3.0' }]),
    installed: new Map(),
    target: { name: 'app', version: '1.0.0', registry_id: 'official' },
    sdkVersion: sdk,
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.steps[0].version, '1.2.0');
});
