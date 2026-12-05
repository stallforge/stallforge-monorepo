// Host conformance controls that stay outside the parallel group runners:
// pgEnv naming, and the audit-hiding negative control (one case via onlyCases).
import assert from 'node:assert/strict';
import test from 'node:test';
import { runHostConformance } from '#sdk/conformance';
import { createPgKernelAdapter } from './conformance/pg-kernel-adapter.mjs';
import { pgEnv } from './support/pg-env.mjs';

function logTiming(label, ms, extra = '') {
  const line = `conformance-timing ${label} ${ms}ms${extra ? ` ${extra}` : ''}`;
  console.log(line);
}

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

test('negative control: a postgres adapter that hides audit rows fails the denied-and-audited case', {
  timeout: 600000,
}, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const started = Date.now();
  const base = createPgKernelAdapter();
  const broken = {
    name: 'kernel-postgres-without-audit',
    create: async (options) => ({ ...(await base.create(options)), audit: () => [] }),
  };
  const report = await runHostConformance(broken, { onlyCases: 'denied-and-audited' });
  logTiming('negative-control/denied-and-audited', Date.now() - started);
  assert.equal(report.ok, false);
  assert.equal(report.results.length, 1);
  assert.equal(report.results[0].status, 'fail');
  assert.ok(report.results[0].id.includes('denied-and-audited'));
});
