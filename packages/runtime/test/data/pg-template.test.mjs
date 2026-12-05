import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { dbCounters, openSlot } from '../database/pg-slot.mjs';
import { openPgBackend, pgDataAvailable, skipPg } from './pg-harness.mjs';

const admin = {
  runtime_url: process.env.PG_TEST_URL ?? '',
  owner_url: process.env.PG_TEST_URL ?? '',
  pooled: false,
  tls_mode: 'plain-local',
  local: true,
};

const payment = (n, extra = {}) => ({
  order_id: `o${n}`,
  event_id: `e${n}`,
  status: 'created',
  amount: '1000',
  attempts: 0,
  settled: false,
  ...extra,
});

test('two backends share one template and two clones', { skip: skipPg }, async (t) => {
  assert.ok(pgDataAvailable.ok, pgDataAvailable.reason);
  const before = dbCounters();
  const first = await openPgBackend(t);
  const second = await openPgBackend(t);
  const after = dbCounters();
  assert.equal(after.created - before.created, 1, 'one template database built');
  assert.equal(after.cloned - before.cloned, 2, 'each backend clones once');
  assert.equal(first.runtimeRole, second.runtimeRole);
});

test('a write in one clone is absent in the other', { skip: skipPg }, async (t) => {
  const a = await openPgBackend(t);
  const b = await openPgBackend(t);
  await a.backend.execute(a.A, a.plugin, 'insert', { table: 'payments', row: payment(1) });
  const count = await b.backend.rowCount(b.A, b.plugin, 'payments');
  assert.equal(count, 0);
});

test('shared runtime role can read and write each clone', { skip: skipPg }, async (t) => {
  const a = await openPgBackend(t);
  const b = await openPgBackend(t);
  assert.equal(a.runtimeRole, secondRole(a, b));
  await a.backend.execute(a.A, a.plugin, 'insert', { table: 'payments', row: payment(10) });
  await b.backend.execute(b.A, b.plugin, 'insert', { table: 'payments', row: payment(11) });
  assert.equal(await a.backend.rowCount(a.A, a.plugin, 'payments'), 1);
  assert.equal(await b.backend.rowCount(b.A, b.plugin, 'payments'), 1);
});

function secondRole(a, b) {
  assert.equal(a.runtimeRole, b.runtimeRole);
  return b.runtimeRole;
}

test('template none returns an unmigrated database and builds no template', { skip: skipPg }, async (t) => {
  const before = dbCounters();
  const opened = await openPgBackend(t, { template: 'none' });
  const after = dbCounters();
  assert.equal(after.cloned - before.cloned, 0);
  assert.equal(after.created - before.created, 1);
  const tables = await opened.ownerCall('query', {
    sql: `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    params: [],
    mode: 'one',
  });
  assert.equal(Number(tables.rows[0].n), 0);
});

test('rowLevelSecurity true and false use different templates', { skip: skipPg }, async (t) => {
  const before = dbCounters();
  const rls = await openPgBackend(t, { rowLevelSecurity: true });
  const plain = await openPgBackend(t, { rowLevelSecurity: false });
  const after = dbCounters();
  assert.ok(after.cloned - before.cloned >= 2);
  // Two keys: at least one new template if earlier tests only built the RLS default.
  assert.ok(after.created - before.created >= 1, 'plain RLS mode builds its own template');
  await rls.backend.execute(rls.A, rls.plugin, 'insert', { table: 'payments', row: payment(20) });
  await plain.backend.execute(plain.A, plain.plugin, 'insert', { table: 'payments', row: payment(21) });
  assert.equal(await rls.backend.rowCount(rls.A, rls.plugin, 'payments'), 1);
  assert.equal(await plain.backend.rowCount(plain.A, plain.plugin, 'payments'), 1);
});

test('clone is dropped with plain command when no session remains', { skip: skipPg }, async (t) => {
  const opened = await openPgBackend(t);
  const name = opened.databaseName;
  assert.ok(/^sft_[0-9a-f]{8}_/.test(name), `expected sft_ scratch name, got ${name}`);
  await opened.cleanup();
  const slot = await openSlot();
  t.after(() => slot.close());
  const found = await slot.call('query', {
    connection: admin,
    role: 'owner',
    sql: `SELECT 1 AS ok FROM pg_database WHERE datname = ?`,
    params: [name],
    mode: 'one',
  });
  assert.equal(found.rows.length, 0);
});

test('open session forces the drop fallback and still cleans up', { skip: skipPg }, async (t) => {
  const opened = await openPgBackend(t);
  const name = opened.databaseName;
  const holder = await openSlot();
  await holder.call('query', {
    connection: opened.connection,
    role: 'owner',
    sql: 'SELECT 1',
    params: [],
    mode: 'one',
  });
  await opened.cleanup();
  await holder.close().catch(() => {});
  const probe = await openSlot();
  t.after(() => probe.close());
  const found = await probe.call('query', {
    connection: admin,
    role: 'owner',
    sql: `SELECT 1 AS ok FROM pg_database WHERE datname = ?`,
    params: [name],
    mode: 'one',
  });
  assert.equal(found.rows.length, 0);
});

test('PG_TEST_TEMPLATE clones an existing database without building', { skip: skipPg }, async (t) => {
  const { ensureTemplate, dropProcessResources } = await import('../support/pg-template.mjs');
  const slot = await openSlot();
  const { shortRunId } = await import('../database/pg-slot.mjs');
  const templateName = `sft_${shortRunId}_tpl_ext_${process.pid.toString(36)}`;
  await slot.call('query', {
    connection: admin,
    role: 'owner',
    sql: `CREATE DATABASE "${templateName}"`,
    params: [],
    mode: 'run',
  });
  await slot.close();
  t.after(async () => {
    const { dropDatabase } = await import('../database/pg-slot.mjs');
    const cleaner = await openSlot();
    try {
      await dropDatabase(cleaner, templateName);
    } finally {
      await cleaner.close();
    }
  });

  const previous = process.env.PG_TEST_TEMPLATE;
  process.env.PG_TEST_TEMPLATE = templateName;
  t.after(() => {
    if (previous === undefined) delete process.env.PG_TEST_TEMPLATE;
    else process.env.PG_TEST_TEMPLATE = previous;
  });

  const before = dbCounters();
  // External empty template: use template none-equivalent via env + declared path would migrate on declare.
  // openPgBackend still declares into the clone; created must stay 0 for in-process template builds.
  const opened = await openPgBackend(t);
  const after = dbCounters();
  assert.equal(after.created - before.created, 0, 'no in-process template build');
  assert.equal(after.cloned - before.cloned, 1);
  assert.ok(opened.databaseName);
  const ensured = await ensureTemplate({
    key: 'ignored',
    build: async () => assert.fail('must not build'),
  });
  assert.equal(ensured.name, templateName);
  assert.equal(ensured.external, true);
  await dropProcessResources().catch(() => {});
});

after(async () => {
  try {
    const { dropProcessResources } = await import('../support/pg-template.mjs');
    await dropProcessResources();
  } catch {
    /* module may be absent while red */
  }
});
