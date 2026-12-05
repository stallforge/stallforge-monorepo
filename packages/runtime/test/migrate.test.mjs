import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checksumOf, loadCoreMigrations, runMigrations } from '../src/store/migrate.mjs';
import { openSystemStore } from '../src/store/sqlite-store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const table = (name) => `CREATE TABLE ${name} (\n  id TEXT PRIMARY KEY\n);\n`;
const step = (id, sql) => ({ id, name: `step_${id}`, sql });
const source = (namespace, ...steps) => ({ namespace, steps });
const fresh = () => openSystemStore({ dataDir: tmp() });
const ledger = (store) => store.all('SELECT namespace, id FROM schema_migrations ORDER BY namespace, id');
const exists = async (store, name) =>
  (await store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name])) !== null;
const code = (expected) => (error) => error.code === expected;

test('the real core migrations apply and the ledger records them', async () => {
  const store = await fresh();
  const core = loadCoreMigrations();
  assert.equal(core.steps[0].id, '0001');
  const { applied } = await runMigrations(store, { sources: [core] });
  assert.equal(applied.length, core.steps.length);
  assert.ok(await exists(store, 'boot_record'));
  assert.deepEqual(
    (await ledger(store)).map((row) => row.id),
    core.steps.map((item) => item.id),
  );
  await store.close();
});

test('order is core first, then plugin namespaces by name, whatever order the sources are given in', async () => {
  const store = await fresh();
  const { applied } = await runMigrations(store, {
    sources: [
      source('plugin:b', step('0001', table('b1'))),
      source('core', step('0001', table('c1')), step('0002', table('c2'))),
      source('plugin:a', step('0001', table('a1'))),
    ],
  });
  assert.deepEqual(
    applied.map((item) => `${item.namespace}/${item.id}`),
    ['core/0001', 'core/0002', 'plugin:a/0001', 'plugin:b/0001'],
  );
  await store.close();
});

test('a postgres source is skipped on SQLite and listed once in skipped', async () => {
  const store = await fresh();
  const { applied, skipped } = await runMigrations(store, {
    sources: [
      source('plugin:z', step('0001', table('z1'))),
      source('postgres', step('0001', 'CREATE TABLE pg_only (\n  id TEXT PRIMARY KEY,\n  payload JSONB\n);\n')),
      source('core', step('0001', table('c1'))),
    ],
  });
  assert.deepEqual(
    applied.map((item) => `${item.namespace}/${item.id}`),
    ['core/0001', 'plugin:z/0001'],
  );
  assert.deepEqual(skipped, [{ namespace: 'postgres', reason: 'postgres_only' }]);
  await store.close();
});

test('a second run applies nothing, and CRLF line endings do not change a checksum', async () => {
  const store = await fresh();
  const sources = [source('core', step('0001', table('a')))];
  assert.equal((await runMigrations(store, { sources })).applied.length, 1);
  assert.equal((await runMigrations(store, { sources })).applied.length, 0);
  assert.equal(checksumOf('a\r\nb'), checksumOf('a\nb'));
  const crlf = [source('core', step('0001', table('a').replace(/\n/g, '\r\n')))];
  assert.equal((await runMigrations(store, { sources: crlf })).applied.length, 0);
  await store.close();
});

test('a changed file stops the run before anything later is applied', async () => {
  const store = await fresh();
  await runMigrations(store, { sources: [source('core', step('0001', table('a')))] });
  await assert.rejects(
    runMigrations(store, { sources: [source('core', step('0001', table('a_changed')), step('0002', table('b')))] }),
    code('migration_checksum_mismatch'),
  );
  assert.deepEqual(await ledger(store), [{ namespace: 'core', id: '0001' }]);
  assert.equal(await exists(store, 'b'), false);
  await store.close();
});

test('data migrated by a newer build is refused, and a lower pending id after a higher applied id is refused', async () => {
  const newer = await fresh();
  await runMigrations(newer, { sources: [source('core', step('0001', table('a')), step('0002', table('b')))] });
  await assert.rejects(
    runMigrations(newer, { sources: [source('core', step('0001', table('a')))] }),
    (error) => error.code === 'migration_unknown_applied' && error.message.includes('0002'),
  );
  await newer.close();
  const skipped = await fresh();
  await runMigrations(skipped, { sources: [source('core', step('0002', table('b')))] });
  await assert.rejects(
    runMigrations(skipped, { sources: [source('core', step('0001', table('a')), step('0002', table('b')))] }),
    code('migration_out_of_order'),
  );
  await skipped.close();
});

test('a failing step rolls back completely, names the namespace and id, and is retried next run', async () => {
  const store = await fresh();
  const broken = step('0001', `${table('dup')}${table('dup')}`);
  await assert.rejects(
    runMigrations(store, { sources: [source('core', broken)] }),
    (error) => error.code === 'migration_failed' && error.message.includes('core 0001'),
  );
  assert.equal(await exists(store, 'dup'), false);
  assert.deepEqual(await ledger(store), []);
  assert.equal(
    (await runMigrations(store, { sources: [source('core', step('0001', table('dup')))] })).applied.length,
    1,
  );
  await store.close();
});

test('a step that is not portable is refused before any step runs', async () => {
  const store = await fresh();
  const good = step('0001', table('valid_one'));
  for (const sql of [
    'INSERT OR IGNORE INTO valid_one (id) VALUES (1);',
    'PRAGMA user_version = 2;',
    'CREATE TABLE x (\n  at TEXT DEFAULT CURRENT_TIMESTAMP\n);',
  ]) {
    await assert.rejects(
      runMigrations(store, { sources: [source('core', good, step('0002', sql))] }),
      code('migration_not_portable'),
    );
    assert.equal(await exists(store, 'valid_one'), false);
  }
  await store.close();
});

test('invalid namespaces, ids, order, text and duplicate namespaces are refused', async () => {
  const store = await fresh();
  const bad = [
    [source('plugin:Bad_Name', step('0001', table('x')))],
    [source('core', step('1', table('x')))],
    [source('core', step('0002', table('x')), step('0001', table('y')))],
    [source('core', step('0001', '   '))],
    [source('core', step('0001', table('x'))), source('core', step('0002', table('y')))],
  ];
  for (const sources of bad) await assert.rejects(runMigrations(store, { sources }), code('migration_invalid'));
  await store.close();
});

test('core migration files must be named NNNN_name.sql; other files are ignored', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '0001_first.sql'), table('a'));
  fs.writeFileSync(path.join(dir, 'README.md'), 'notes');
  assert.deepEqual(
    loadCoreMigrations(dir).steps.map((item) => item.id),
    ['0001'],
  );
  fs.writeFileSync(path.join(dir, 'bad name.sql'), table('b'));
  assert.throws(() => loadCoreMigrations(dir), code('migration_invalid'));
});

test('plugin steps are recorded under their own namespace', async () => {
  const store = await fresh();
  await runMigrations(store, { sources: [source('plugin:shop-tools', step('0001', table('p_shop_tools__item')))] });
  assert.deepEqual(await ledger(store), [{ namespace: 'plugin:shop-tools', id: '0001' }]);
  await store.close();
});

test('two instances migrating the same database at once apply each step exactly once', async () => {
  const dir = tmp();
  const worker = path.join(here, 'helpers', 'migrate-worker.mjs');
  const run = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [worker, dir, '40'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.stderr.on('data', (chunk) => {
        err += chunk;
      });
      child.on('close', (status) =>
        status === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker failed: ${err}`)),
      );
    });
  const [first, second] = await Promise.all([run(), run()]);
  const all = [...first.applied, ...second.applied];
  assert.equal(all.length, 40);
  assert.equal(new Set(all).size, 40);
  const store = await openSystemStore({ dataDir: dir });
  assert.equal((await store.all("SELECT id FROM schema_migrations WHERE namespace = 'plugin:race'")).length, 40);
  await store.close();
});
