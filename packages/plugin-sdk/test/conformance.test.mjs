import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestkitAdapter, runHostConformance } from '../src/conformance/index.mjs';

const failures = (report) =>
  report.results.filter((item) => item.status === 'fail').map((item) => `${item.group}/${item.id}: ${item.message}`);

test('the guard group passes on the testkit host (first tracer path: adapter, runner, guard)', async () => {
  const report = await runHostConformance(createTestkitAdapter(), { only: ['guard'] });
  assert.deepEqual(failures(report), []);
  assert.equal(report.results.length, 6);
  assert.equal(report.ok, true);
});
