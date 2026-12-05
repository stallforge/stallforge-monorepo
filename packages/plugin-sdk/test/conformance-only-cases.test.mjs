import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestkitAdapter, runHostConformance } from '../src/conformance/index.mjs';

test('onlyCases as a string matches case ids that contain it', async () => {
  const report = await runHostConformance(createTestkitAdapter(), {
    onlyCases: 'denied-and-audited',
  });
  assert.ok(report.results.length >= 1);
  assert.ok(report.results.every((item) => item.id.includes('denied-and-audited')));
  assert.ok(report.results.every((item) => item.status === 'pass' || item.status === 'fail'));
});

test('onlyCases as an array matches exact ids or group-slash-id; unknown entry throws', async () => {
  const report = await runHostConformance(createTestkitAdapter(), {
    onlyCases: ['an-undeclared-capability-is-denied-and-audited'],
  });
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].id, 'an-undeclared-capability-is-denied-and-audited');

  const byPath = await runHostConformance(createTestkitAdapter(), {
    onlyCases: ['capabilities/an-undeclared-capability-is-denied-and-audited'],
  });
  assert.equal(byPath.results.length, 1);

  await assert.rejects(
    () => runHostConformance(createTestkitAdapter(), { onlyCases: ['no-such-case-id-xyz'] }),
    (error) => {
      assert.equal(error instanceof TypeError, true);
      assert.match(String(error.message), /no-such-case-id-xyz/);
      return true;
    },
  );
});

test('onlyCases with only narrows further; skip still reports skipped; source order kept', async () => {
  const report = await runHostConformance(createTestkitAdapter(), {
    only: ['capabilities', 'guard'],
    onlyCases: 'denied-and-audited',
    skip: { guard: 'guard skipped for this check' },
  });
  assert.ok(report.results.some((item) => item.group === 'guard' && item.status === 'skipped'));
  const ran = report.results.filter((item) => item.status !== 'skipped');
  assert.ok(ran.every((item) => item.group === 'capabilities'));
  assert.ok(ran.every((item) => item.id.includes('denied-and-audited')));
  // Source order: capabilities entries precede guard skip rows.
  const firstGuard = report.results.findIndex((item) => item.group === 'guard');
  const lastCap = report.results.map((item) => item.group).lastIndexOf('capabilities');
  if (firstGuard >= 0 && lastCap >= 0) assert.ok(lastCap < firstGuard);
});
