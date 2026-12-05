// Host conformance on PostgreSQL vs SQLite: same case ids and outcomes; pgEnv gate; broken adapter.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFORMANCE_GROUPS, runHostConformance } from '#sdk/conformance';
import { createKernelAdapter } from './conformance/kernel-adapter.mjs';
import { createPgKernelAdapter } from './conformance/pg-kernel-adapter.mjs';
import { pgEnv } from './support/pg-env.mjs';

const key = (item) => `${item.group}/${item.id}`;
const failures = (report) =>
  report.results.filter((item) => item.status === 'fail').map((item) => `${key(item)}: ${item.message}`);

test('pgEnv reports not run with variable names only when unset', () => {
  const previous = {
    PG_PLUGIN_BUNDLE: process.env.PG_PLUGIN_BUNDLE,
    PG_TEST_URL: process.env.PG_TEST_URL,
    PG_REQUIRED: process.env.PG_REQUIRED,
  };
  try {
    delete process.env.PG_PLUGIN_BUNDLE;
    delete process.env.PG_TEST_URL;
    delete process.env.PG_REQUIRED;
    const missing = pgEnv();
    assert.equal(missing.ok, false);
    assert.match(missing.reason, /PG_PLUGIN_BUNDLE/);
    assert.match(missing.reason, /PG_TEST_URL/);
    assert.doesNotMatch(missing.reason, /postgres:\/\//);
    process.env.PG_REQUIRED = '1';
    assert.throws(
      () => pgEnv({ required: true }),
      (error) => error.code === 'pg_required',
    );
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('tracer: one conformance group runs end to end on the postgres adapter', { timeout: 600_000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  // Fresh cutover avoids a leftover slot template from an earlier killed run.
  const previousFresh = process.env.CONFORMANCE_FRESH;
  process.env.CONFORMANCE_FRESH = '1';
  try {
    const adapter = createPgKernelAdapter();
    if (adapter.notRun) {
      t.skip(adapter.notRun);
      return;
    }
    const report = await runHostConformance(adapter, { only: ['capabilities'] });
    assert.deepEqual(failures(report), []);
    assert.equal(report.ok, true);
    assert.ok(report.results.length > 0);
    assert.ok(report.results.every((item) => item.group === 'capabilities'));
  } finally {
    if (previousFresh === undefined) delete process.env.CONFORMANCE_FRESH;
    else process.env.CONFORMANCE_FRESH = previousFresh;
  }
});

test('all groups on postgres match the sqlite kernel case ids and outcomes', { timeout: 1_800_000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  // One group at a time keeps peak memory down (a single all-groups pass was killed by the OS).
  const postgresResults = [];
  for (const group of CONFORMANCE_GROUPS) {
    const pgAdapter = createPgKernelAdapter();
    if (pgAdapter.notRun) {
      t.skip(pgAdapter.notRun);
      return;
    }
    const report = await runHostConformance(pgAdapter, { only: [group] });
    assert.deepEqual(failures(report), [], `postgres failures in ${group}`);
    postgresResults.push(...report.results);
    process.stdout.write(`conformance-pg group ${group}: ${report.results.length} cases\n`);
  }
  const sqlite = await runHostConformance(createKernelAdapter());
  assert.deepEqual(failures(sqlite), []);
  assert.deepEqual(postgresResults.map(key), sqlite.results.map(key), 'the hosts ran different cases');
  assert.deepEqual(
    postgresResults.map((item) => item.status),
    sqlite.results.map((item) => item.status),
  );
  const seen = new Set(postgresResults.map((item) => item.group));
  for (const group of CONFORMANCE_GROUPS) assert.ok(seen.has(group), `no case ran for the group ${group}`);
  const skipped = postgresResults
    .filter((item) => item.status === 'skipped')
    .map((item) => `${key(item)}: ${item.message}`);
  for (const item of postgresResults) {
    if (item.status === 'skipped')
      assert.ok(item.message.trim().length >= 5, `${key(item)} was skipped without a reason`);
  }
  assert.deepEqual(skipped, []);
  process.stdout.write(`conformance-pg: ${postgresResults.length} cases; skipped ${skipped.length}\n`);
});

test('negative control: a postgres adapter that hides audit rows fails', { timeout: 600_000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const base = createPgKernelAdapter();
  if (base.notRun) {
    t.skip(base.notRun);
    return;
  }
  const broken = {
    name: 'kernel-postgres-without-audit',
    create: async (options) => ({ ...(await base.create(options)), audit: () => [] }),
  };
  const report = await runHostConformance(broken, { only: ['capabilities'] });
  assert.equal(report.ok, false);
  assert.ok(report.results.some((item) => item.status === 'fail' && item.id.includes('denied-and-audited')));
});
