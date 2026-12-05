// The success criterion: one conformance suite, two hosts. A skip needs a stated reason (at least 5 characters) and is listed;
// both lists start empty.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFORMANCE_GROUPS, createTestkitAdapter, runHostConformance } from '#sdk/conformance';
import { createKernelAdapter } from './conformance/kernel-adapter.mjs';

const SKIPS = { testkit: {}, kernel: {} };
const reports = {};
const run = (name, adapter) => (reports[name] ??= runHostConformance(adapter, { skip: SKIPS[name] }));
const key = (item) => `${item.group}/${item.id}`;
const failures = (report) =>
  report.results.filter((item) => item.status === 'fail').map((item) => `${key(item)}: ${item.message}`);

test('the testkit host passes every group', { timeout: 600000 }, async () => {
  const report = await run('testkit', createTestkitAdapter());
  assert.deepEqual(failures(report), []);
  assert.equal(report.ok, true);
});

test('the real kernel passes every group', { timeout: 900000 }, async () => {
  const report = await run('kernel', createKernelAdapter());
  assert.deepEqual(failures(report), []);
  assert.equal(report.ok, true);
});

test('both hosts run the same cases with the same outcomes, cover every group and skip nothing silently', {
  timeout: 900000,
}, async () => {
  const testkit = await run('testkit', createTestkitAdapter());
  const kernel = await run('kernel', createKernelAdapter());
  assert.deepEqual(kernel.results.map(key), testkit.results.map(key), 'the hosts ran different cases');
  assert.deepEqual(
    kernel.results.map((item) => item.status),
    testkit.results.map((item) => item.status),
  );
  const seen = new Set(kernel.results.map((item) => item.group));
  for (const group of CONFORMANCE_GROUPS) assert.ok(seen.has(group), `no case ran for the group ${group}`);
  for (const item of [...testkit.results, ...kernel.results]) {
    if (item.status === 'skipped')
      assert.ok(item.message.trim().length >= 5, `${key(item)} was skipped without a reason`);
  }
  const skipped = kernel.results
    .filter((item) => item.status === 'skipped')
    .map((item) => `${key(item)}: ${item.message}`);
  if (Object.keys(SKIPS.kernel).length === 0) assert.deepEqual(skipped, []);
});

test('negative control: a kernel adapter that hides audit rows fails the capability group', {
  timeout: 300000,
}, async () => {
  const base = createKernelAdapter();
  const broken = {
    name: 'kernel-without-audit',
    create: async (options) => ({ ...(await base.create(options)), audit: () => [] }),
  };
  const report = await runHostConformance(broken, { only: ['capabilities'] });
  assert.equal(report.ok, false);
  assert.ok(report.results.some((item) => item.status === 'fail' && item.id.includes('denied-and-audited')));
});
