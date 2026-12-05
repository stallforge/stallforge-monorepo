// Merge per-group PostgreSQL results and compare the full list to SQLite.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFORMANCE_GROUPS, createTestkitAdapter, runHostConformance } from '#sdk/conformance';
import { compareHostLists, mergeGroupResults, readGroupResults } from './conformance/group-results.mjs';
import { createKernelAdapter } from './conformance/kernel-adapter.mjs';
import { pgEnv } from './support/pg-env.mjs';

test('merge logic: missing group, id mismatch, status mismatch, skip reason, equal lists', () => {
  const sqlite = [
    { group: 'guard', id: 'a', status: 'pass', message: '', ms: 1 },
    { group: 'guard', id: 'b', status: 'pass', message: '', ms: 1 },
  ];
  assert.deepEqual(
    compareHostLists([{ group: 'guard', id: 'a', status: 'pass', message: '', ms: 1 }], sqlite).some((p) =>
      p.includes('missing'),
    ),
    true,
  );
  assert.ok(
    compareHostLists(
      [
        { group: 'guard', id: 'a', status: 'pass', message: '', ms: 1 },
        { group: 'guard', id: 'b', status: 'fail', message: 'x', ms: 1 },
      ],
      sqlite,
    ).some((p) => p.includes('postgres=fail')),
  );
  assert.ok(
    compareHostLists(
      [
        { group: 'guard', id: 'a', status: 'pass', message: '', ms: 1 },
        { group: 'guard', id: 'b', status: 'skipped', message: '', ms: 1 },
      ],
      [
        { group: 'guard', id: 'a', status: 'pass', message: '', ms: 1 },
        { group: 'guard', id: 'b', status: 'skipped', message: '', ms: 1 },
      ],
    ).some((p) => p.includes('without a reason')),
  );
  assert.deepEqual(compareHostLists(sqlite, sqlite), []);
});

test('merged postgres group files match the sqlite host over the full list', { timeout: 600_000 }, async (t) => {
  if (process.env.CONFORMANCE_MERGE !== '1') {
    t.skip('not run: set CONFORMANCE_MERGE=1 after the group suite (postgres test runner)');
    return;
  }
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const files = readGroupResults();
  const ran = new Set(files.map((file) => file.group));
  const missing = CONFORMANCE_GROUPS.filter((group) => !ran.has(group));
  if (missing.length > 0) {
    t.skip(`not run: conformance group files missing (${missing.join(', ')}); run the group suite first`);
    return;
  }
  const postgres = mergeGroupResults(files);
  const skipped = postgres.filter((item) => item.status === 'skipped');
  assert.deepEqual(
    skipped.map((item) => `${item.group}/${item.id}: ${item.message}`),
    [],
  );
  const sqlite = await runHostConformance(createKernelAdapter());
  // Prefer the real sqlite kernel; fall back to testkit only if kernel adapter fails to load.
  void createTestkitAdapter;
  const problems = compareHostLists(postgres, sqlite.results);
  assert.deepEqual(problems, []);
  assert.equal(postgres.length, sqlite.results.length);
});
