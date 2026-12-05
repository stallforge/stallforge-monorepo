// One PostgreSQL conformance group per process (selected by CONFORMANCE_GROUP).
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFORMANCE_GROUPS, runHostConformance } from '#sdk/conformance';
import { writeGroupResults } from './conformance/group-results.mjs';
import { createPgKernelAdapter } from './conformance/pg-kernel-adapter.mjs';
import { slotName } from './conformance/pg-slots.mjs';
import { pgEnv } from './support/pg-env.mjs';

const selected = process.env.CONFORMANCE_GROUP ?? null;
// Plain `npm test` must not run every group in one process; the pg runner sets CONFORMANCE_GROUP.
const groups = selected ? [selected] : [];

if (selected && !CONFORMANCE_GROUPS.includes(selected)) {
  throw new Error(`CONFORMANCE_GROUP is not a known group: ${selected}`);
}

if (!selected) {
  test('conformance group runner requires CONFORMANCE_GROUP', (t) => {
    t.skip('not run: set CONFORMANCE_GROUP (and a slot) via the postgres test runner');
  });
}

if (process.env.CONFORMANCE_SLOT_INDEX !== undefined && !process.env.CONFORMANCE_SLOT) {
  process.env.CONFORMANCE_SLOT = slotName(Number(process.env.CONFORMANCE_SLOT_INDEX));
}

for (const group of groups) {
  test(`conformance group ${group} on postgres`, { timeout: 1_200_000 }, async (t) => {
    const env = pgEnv();
    if (!env.ok) {
      t.skip(env.reason);
      return;
    }
    const adapter = createPgKernelAdapter();
    const report = await runHostConformance(adapter, { only: [group] });
    writeGroupResults(group, report);
    const failed = report.results.filter((item) => item.status === 'fail');
    assert.deepEqual(
      failed.map((item) => `${item.group}/${item.id}: ${item.message}`),
      [],
    );
    assert.ok(report.results.length > 0, `no case ran for ${group}`);
    assert.ok(report.results.every((item) => item.group === group));
    const skipped = report.results.filter((item) => item.status === 'skipped');
    assert.deepEqual(
      skipped.map((item) => `${item.group}/${item.id}: ${item.message}`),
      [],
    );
  });
}
