// PostgreSQL migration runner: real owner connection through the plugin handlers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { lockKeyFor } from '../../src/store/lock-strategies.mjs';
import { loadCoreMigrations, runMigrations } from '../../src/store/migrate.mjs';
import { newProviderStore, skipPg, skipPooled } from './pg-slot.mjs';

const table = (name) => `CREATE TABLE ${name} (\n  id TEXT PRIMARY KEY\n);\n`;
const step = (id, sql, extra = {}) => ({ id, name: `step_${id}`, sql, ...extra });
const source = (namespace, ...steps) => ({ namespace, steps });
const code = (expected) => (error) => error.code === expected;
const ledger = (store) => store.all('SELECT namespace, id FROM schema_migrations ORDER BY namespace, id');

test('core migrations apply on PostgreSQL and match SQLite table and column names', { skip: skipPg }, async (t) => {
  const { openSystemStore } = await import('../../src/store/sqlite-store.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-pg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sqlite = await openSystemStore({ filePath: path.join(dir, 'system.db') });
  t.after(() => sqlite.close());
  const core = loadCoreMigrations();
  await runMigrations(sqlite, { sources: [core] });
  const sqliteTables = (
    await sqlite.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  ).map((row) => row.name);
  const sqliteColumns = (await sqlite.all('PRAGMA table_info(boot_record)')).map((row) => row.name);

  const { store } = await newProviderStore(t);
  const { applied } = await runMigrations(store, { sources: [core] });
  assert.equal(applied.length, core.steps.length);
  const tables = await store.all(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       AND table_name NOT IN ('schema_migrations', 'migration_lock')
     ORDER BY table_name`,
  );
  assert.deepEqual(
    tables.map((row) => row.name).filter((name) => sqliteTables.includes(name)),
    sqliteTables.filter((name) => name !== 'schema_migrations' && name !== 'migration_lock'),
  );
  const columns = await store.all(
    `SELECT column_name AS name FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'boot_record' ORDER BY ordinal_position`,
  );
  assert.deepEqual(
    columns.map((row) => row.name),
    sqliteColumns,
  );
});

test('a rerun applies nothing', { skip: skipPg }, async (t) => {
  const { store } = await newProviderStore(t);
  const sources = [source('core', step('0001', table('a')))];
  assert.equal((await runMigrations(store, { sources })).applied.length, 1);
  assert.equal((await runMigrations(store, { sources })).applied.length, 0);
});

test('two concurrent runners apply each step exactly once', { skip: skipPg }, async (t) => {
  const { store } = await newProviderStore(t);
  const steps = Array.from({ length: 8 }, (_, i) => step(String(i + 1).padStart(4, '0'), table(`t_${i + 1}`)));
  const sources = [source('core', ...steps)];
  const [first, second] = await Promise.all([runMigrations(store, { sources }), runMigrations(store, { sources })]);
  const all = [...first.applied, ...second.applied];
  assert.equal(all.length, steps.length);
  assert.equal(new Set(all.map((item) => `${item.namespace}/${item.id}`)).size, steps.length);
  assert.equal((await ledger(store)).length, steps.length);
});

test('two concurrent runners over a pooled second store apply each step once', { skip: skipPooled }, async (t) => {
  const direct = await newProviderStore(t);
  const pooled = await newProviderStore(t, { pooled: true });
  // Same database: open a second store on the first scratch database through the pooler.
  const { createProviderStore } = await import('../../src/database/provider.mjs');
  const { openSlot } = await import('./pg-slot.mjs');
  const slot = await openSlot();
  t.after(() => slot.close());
  const pooledStore = await createProviderStore({
    call: slot.call,
    connection: direct.database.pooledConnection,
    role: 'owner',
  });
  t.after(() => pooledStore.close());
  const steps = Array.from({ length: 6 }, (_, i) => step(String(i + 1).padStart(4, '0'), table(`p_${i + 1}`)));
  const sources = [source('core', ...steps)];
  const [first, second] = await Promise.all([
    runMigrations(direct.store, { sources }),
    runMigrations(pooledStore, { sources }),
  ]);
  const all = [...first.applied, ...second.applied];
  assert.equal(all.length, steps.length);
  assert.equal(new Set(all.map((item) => item.id)).size, steps.length);
  void pooled;
});

test('an advisory lock is held during a slow step and released after', { skip: skipPg }, async (t) => {
  const { store, call, connection } = await newProviderStore(t);
  const key = Number(BigInt.asUintN(32, BigInt(lockKeyFor('core'))));
  const classid = Number(BigInt.asUintN(32, BigInt(lockKeyFor('core')) >> 32n));
  const slow = step('0001', 'SELECT pg_sleep(1);\nCREATE TABLE slow_one (\n  id TEXT PRIMARY KEY\n);\n');
  const running = runMigrations(store, { sources: [source('core', slow)] });
  await new Promise((resolve) => setTimeout(resolve, 200));
  const held = await call('query', {
    connection,
    role: 'owner',
    sql: `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ?`,
    params: [classid, key],
    mode: 'one',
  });
  assert.ok(held.rows[0].n >= 1, 'expected an advisory lock while the step runs');
  await running;
  // Poll briefly: other parallel suite migrations may still hold the same cluster-wide key.
  let remaining = 1;
  for (let i = 0; i < 40; i += 1) {
    const after = await call('query', {
      connection,
      role: 'owner',
      sql: `SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND classid = ? AND objid = ?`,
      params: [classid, key],
      mode: 'one',
    });
    remaining = after.rows[0].n;
    if (remaining === 0) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(remaining, 0);
});

test('a failing step leaves no table and no ledger row', { skip: skipPg }, async (t) => {
  const { store } = await newProviderStore(t);
  await assert.rejects(
    runMigrations(store, { sources: [source('core', step('0001', `${table('dup')}${table('dup')}`))] }),
    code('migration_failed'),
  );
  assert.deepEqual(await ledger(store), []);
  const tables = await store.all(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'dup'`,
  );
  assert.deepEqual(tables, []);
});

test('checksum mismatch and out-of-order and unknown-applied stop the runner', { skip: skipPg }, async (t) => {
  const { store } = await newProviderStore(t);
  await runMigrations(store, { sources: [source('core', step('0001', table('a')))] });
  await assert.rejects(
    runMigrations(store, {
      sources: [source('core', step('0001', table('a_changed')), step('0002', table('b')))],
    }),
    code('migration_checksum_mismatch'),
  );
  assert.deepEqual(await ledger(store), [{ namespace: 'core', id: '0001' }]);

  const other = await newProviderStore(t);
  await runMigrations(other.store, { sources: [source('core', step('0002', table('b')))] });
  await assert.rejects(
    runMigrations(other.store, {
      sources: [source('core', step('0001', table('a')), step('0002', table('b')))],
    }),
    code('migration_out_of_order'),
  );

  const newer = await newProviderStore(t);
  await runMigrations(newer.store, {
    sources: [source('core', step('0001', table('a')), step('0002', table('b')))],
  });
  await assert.rejects(
    runMigrations(newer.store, { sources: [source('core', step('0001', table('a')))] }),
    code('migration_unknown_applied'),
  );
  await runMigrations(newer.store, {
    sources: [source('postgres', step('0001', table('pg_a')), step('0002', table('pg_b')))],
  });
  await assert.rejects(
    runMigrations(newer.store, {
      sources: [
        source('core', step('0001', table('a')), step('0002', table('b'))),
        source('postgres', step('0001', table('pg_a'))),
      ],
    }),
    code('migration_unknown_applied'),
  );
});

test('holding the namespace lock makes a short lockTimeout fail with store_busy', { skip: skipPg }, async (t) => {
  const holder = await newProviderStore(t);
  const { createProviderStore } = await import('../../src/database/provider.mjs');
  const { openSlot } = await import('./pg-slot.mjs');
  const slot = await openSlot();
  t.after(() => slot.close());
  const shared = await createProviderStore({
    call: slot.call,
    connection: holder.database.connection,
    role: 'owner',
  });
  t.after(() => shared.close());
  const sources = [source('core', step('0001', table('blocked')))];
  const gate = Promise.withResolvers();
  const holding = holder.store.transaction(async (tx) => {
    await tx.get('SELECT pg_advisory_xact_lock(?) AS locked', [lockKeyFor('core')]);
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 1500));
  });
  await gate.promise;
  const started = Date.now();
  try {
    await assert.rejects(
      runMigrations(shared, { sources, timeouts: { lockTimeoutMs: 300 } }),
      (error) => error.code === 'store_busy' && Date.now() - started < 2000,
    );
  } finally {
    await holding;
  }
  assert.equal((await runMigrations(shared, { sources })).applied.length, 1);
});

test('a step that sleeps past statementTimeoutMs fails and records nothing', { skip: skipPg }, async (t) => {
  const { store } = await newProviderStore(t);
  await assert.rejects(
    runMigrations(store, {
      sources: [
        source(
          'core',
          step('0001', 'SELECT pg_sleep(2);\nCREATE TABLE timed (\n  id TEXT PRIMARY KEY\n);\n', {
            statementTimeoutMs: 200,
          }),
        ),
      ],
    }),
    (error) => error.code === 'migration_failed' || error.code === 'store_failed' || error.code === 'store_busy',
  );
  assert.deepEqual(await ledger(store), []);
});

test('a postgres namespace step with a PostgreSQL-only type applies', { skip: skipPg }, async (t) => {
  const { store } = await newProviderStore(t);
  const { applied, skipped } = await runMigrations(store, {
    sources: [
      source('core', step('0001', table('portable'))),
      source('postgres', step('0001', 'CREATE TABLE pg_only (\n  id TEXT PRIMARY KEY,\n  payload JSONB\n);\n')),
    ],
  });
  assert.deepEqual(
    applied.map((item) => `${item.namespace}/${item.id}`),
    ['core/0001', 'postgres/0001'],
  );
  assert.deepEqual(skipped, []);
  assert.ok(
    (await store.get(
      `SELECT 1 AS ok FROM information_schema.columns WHERE table_name = 'pg_only' AND column_name = 'payload'`,
    )) !== null,
  );
});

test('prepareProviderStore returns a ready store and closes it on failure', { skip: skipPg }, async (t) => {
  const { openSlot, scratchDatabase } = await import('./pg-slot.mjs');
  const slot = await openSlot();
  t.after(() => slot.close());
  const database = await scratchDatabase(slot);
  t.after(() => database.drop());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-core-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, '0001_ok.sql'), table('prepared'));
  const ready = await prepareProviderStore({
    call: slot.call,
    connection: database.connection,
    coreDir: dir,
    postgresDir: path.join(dir, 'missing'),
  });
  t.after(() => ready.store.close());
  assert.equal(ready.applied.length, 1);
  assert.equal(await ready.store.get('SELECT id FROM prepared WHERE id = ?', ['missing']), null);

  const badDb = await scratchDatabase(slot);
  t.after(() => badDb.drop());
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-bad-'));
  t.after(() => fs.rmSync(badDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(badDir, '0001_bad.sql'), `${table('x')}${table('x')}`);
  let closed = false;
  const failingCall = async (handler, input) => {
    if (handler === 'close') closed = true;
    return slot.call(handler, input);
  };
  await assert.rejects(
    prepareProviderStore({ call: failingCall, connection: badDb.connection, coreDir: badDir }),
    code('migration_failed'),
  );
  assert.equal(closed, true);
});
