// UNTESTED DRAFT
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { STORE_ERROR_API_CODES } from '../src/store/errors.mjs';
import { prepareSystemStore } from '../src/store/index.mjs';
import { newId, normalizeEmail, nowIso } from '../src/store/normalize.mjs';
import { openSystemStore } from '../src/store/sqlite-store.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const posix = process.platform === 'win32' ? 'not run: windows' : false;
const dirs = [];
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store-'));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});
const open = (options = {}) => openSystemStore({ dataDir: tmp(), ...options });
const code = (expected) => (error) => error.code === expected;

test('a fresh data directory ends with a ledger row and an active boot record', async () => {
  const dir = tmp();
  const { store, applied, bootRecord } = await prepareSystemStore({ dataDir: dir });
  try {
    assert.ok(fs.existsSync(path.join(dir, 'system.db')));
    assert.equal(applied[0].namespace, 'core');
    assert.equal(applied[0].id, '0001');
    assert.equal(bootRecord.provider, 'sqlite');
    assert.equal(bootRecord.connectionRef, 'file:system.db');
    assert.equal(bootRecord.generation, 1);
    assert.equal(bootRecord.state, 'active');
    const ledger = await store.all('SELECT namespace, id FROM schema_migrations');
    assert.ok(ledger.some((row) => row.namespace === 'core' && row.id === '0001'));
  } finally {
    await store.close();
  }
});

test('the engine settings are the ones the design needs', async () => {
  const store = await open();
  assert.deepEqual(await store.get('PRAGMA journal_mode'), { journal_mode: 'wal' });
  assert.deepEqual(await store.get('PRAGMA foreign_keys'), { foreign_keys: 1 });
  assert.deepEqual(await store.get('PRAGMA synchronous'), { synchronous: 2 });
  assert.deepEqual(await store.get('PRAGMA busy_timeout'), { timeout: 5000 });
  assert.equal(store.kind, 'sqlite');
  assert.match(store.info.version, /^\d+\.\d+\.\d+/);
  await store.close();
});

test('the data folder and the database file are owner-only', { skip: posix }, async () => {
  const dir = path.join(tmp(), 'nested', 'data');
  const store = await openSystemStore({ dataDir: dir });
  assert.equal(fs.statSync(dir).mode & 0o077, 0);
  assert.equal(fs.statSync(path.join(dir, 'system.db')).mode & 0o077, 0);
  await store.close();
});

test('rows are plain objects, a missing row is null, bad parameters are refused', async () => {
  const store = await open();
  await store.exec('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER)');
  await store.run('INSERT INTO t (id, n) VALUES (?, ?)', ['a', 1]);
  const row = await store.get('SELECT id, n FROM t WHERE id = ?', ['a']);
  assert.deepEqual(row, { id: 'a', n: 1 });
  assert.equal(Object.getPrototypeOf(row), Object.prototype);
  assert.deepEqual(await store.all('SELECT id FROM t'), [{ id: 'a' }]);
  assert.equal(await store.get('SELECT id FROM t WHERE id = ?', ['zzz']), null);
  for (const bad of [undefined, true, {}, new Date()]) {
    await assert.rejects(store.get('SELECT ? AS x', [bad]), code('store_misuse'));
  }
  await store.close();
});

test('a transaction commits, rolls back on any error and rethrows the original error', async () => {
  const store = await open();
  await store.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
  await store.transaction(async (tx) => {
    await tx.run('INSERT INTO t (id) VALUES (?)', ['kept']);
  });
  const boom = new Error('stop here');
  await assert.rejects(
    store.transaction(async (tx) => {
      await tx.run('INSERT INTO t (id) VALUES (?)', ['lost']);
      throw boom;
    }),
    (error) => error === boom,
  );
  assert.deepEqual(await store.all('SELECT id FROM t'), [{ id: 'kept' }]);
  assert.equal(await store.transaction(async () => 42), 42);
  await store.close();
});

test('50 concurrent read-modify-write transactions lose no update', async () => {
  const store = await open();
  await store.exec('CREATE TABLE counter (id INTEGER PRIMARY KEY, n INTEGER NOT NULL)');
  await store.run('INSERT INTO counter (id, n) VALUES (1, 0)');
  await Promise.all(
    Array.from({ length: 50 }, () =>
      store.transaction(async (tx) => {
        const row = await tx.get('SELECT n FROM counter WHERE id = 1');
        await new Promise((resolve) => setImmediate(resolve));
        await tx.run('UPDATE counter SET n = ? WHERE id = 1', [row.n + 1]);
      }),
    ),
  );
  assert.equal((await store.get('SELECT n FROM counter WHERE id = 1')).n, 50);
  await store.close();
});

test('a call outside a transaction waits for the running transaction', async () => {
  const store = await open();
  await store.exec('CREATE TABLE seq (n INTEGER NOT NULL)');
  const events = [];
  const slow = store.transaction(async (tx) => {
    await tx.run('INSERT INTO seq (n) VALUES (1)');
    await new Promise((resolve) => setTimeout(resolve, 40));
    events.push('commit');
  });
  const read = store.get('SELECT COUNT(*) AS n FROM seq').then((row) => events.push(`read ${row.n}`));
  await Promise.all([slow, read]);
  assert.deepEqual(events, ['commit', 'read 1']);
  await store.close();
});

test('misuse fails at once: store call inside a transaction, nested transaction, finished handle', async () => {
  const store = await open();
  await assert.rejects(
    store.transaction(async () => {
      await store.get('SELECT 1 AS one');
    }),
    code('store_misuse'),
  );
  await assert.rejects(
    store.transaction(async () => store.transaction(async () => 1)),
    code('store_misuse'),
  );
  let leaked;
  await store.transaction(async (tx) => {
    leaked = tx;
  });
  await assert.rejects(leaked.get('SELECT 1 AS one'), code('store_closed'));
  assert.equal((await store.get('SELECT 1 AS one')).one, 1);
  await store.close();
});

test('unique and other constraint violations map to closed codes that exist in the API list', async () => {
  const store = await open();
  await store.exec('CREATE TABLE parent (id TEXT PRIMARY KEY)');
  await store.exec('CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent (id))');
  await store.run('INSERT INTO parent (id) VALUES (?)', ['p']);
  await assert.rejects(
    store.run('INSERT INTO parent (id) VALUES (?)', ['p']),
    (error) => error.code === 'store_unique' && error.apiCode === 'conflict',
  );
  await assert.rejects(
    store.run('INSERT INTO child (id, parent_id) VALUES (?, ?)', ['c', 'missing']),
    code('store_constraint'),
  );
  const known = new Set(errorCodes.codes.map((item) => item.code));
  for (const apiCode of Object.values(STORE_ERROR_API_CODES)) assert.ok(known.has(apiCode), apiCode);
  await store.close();
});

test('after-commit hooks run in order after a commit, never after a rollback, and a failing hook cannot undo the commit', async () => {
  const seen = [];
  const store = await open({ onHookError: (error) => seen.push(error.message) });
  const order = [];
  await store.transaction(async (tx) => {
    tx.afterCommit(() => order.push('a'));
    tx.afterCommit(async () => {
      order.push('b');
    });
  });
  assert.deepEqual(order, ['a', 'b']);
  await assert.rejects(
    store.transaction(async (tx) => {
      tx.afterCommit(() => order.push('never'));
      throw new Error('stop');
    }),
    /stop/,
  );
  assert.deepEqual(order, ['a', 'b']);
  await store.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
  await store.transaction(async (tx) => {
    await tx.run('INSERT INTO t (id) VALUES (?)', ['x']);
    tx.afterCommit(() => {
      throw new Error('hook boom');
    });
  });
  assert.deepEqual(seen, ['hook boom']);
  assert.equal(store.hookFailures, 1);
  assert.deepEqual(await store.all('SELECT id FROM t'), [{ id: 'x' }]);
  await store.close();
});

test('another writer holding the lock gives a busy error that the API maps to unavailable', async () => {
  const dir = tmp();
  const store = await openSystemStore({ dataDir: dir, busyTimeoutMs: 50 });
  await store.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)');
  const other = new DatabaseSync(path.join(dir, 'system.db'));
  other.exec('BEGIN IMMEDIATE');
  try {
    await assert.rejects(
      store.transaction(async () => undefined),
      (error) => error.code === 'store_busy' && error.apiCode === 'unavailable',
    );
  } finally {
    other.exec('ROLLBACK');
    other.close();
  }
  await store.transaction(async (tx) => tx.run('INSERT INTO t (id) VALUES (1)'));
  assert.equal((await store.get('SELECT COUNT(*) AS n FROM t')).n, 1);
  await store.close();
});

test('a process killed inside a transaction leaves the committed row and none of the open one', {
  skip: posix,
}, async () => {
  const file = path.join(tmp(), 'system.db');
  const child = spawnSync(process.execPath, [path.join(here, 'helpers', 'crash-writer.mjs'), file], {
    encoding: 'utf8',
  });
  assert.equal(child.signal, 'SIGKILL', child.stderr);
  const store = await openSystemStore({ filePath: file });
  assert.deepEqual(await store.all('SELECT label FROM crash_items ORDER BY label'), [{ label: 'committed' }]);
  await store.close();
});

test('close waits for queued work and later calls fail with a closed error', async () => {
  const store = await open();
  await store.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
  const pending = store.run('INSERT INTO t (id) VALUES (?)', ['x']);
  await store.close();
  assert.equal((await pending).changes, 1);
  await assert.rejects(store.get('SELECT 1 AS one'), code('store_closed'));
  await store.close();
});

test('email text is normalized so one address cannot be stored twice', async () => {
  assert.equal(normalizeEmail('  Ann@Example.COM '), 'ann@example.com');
  assert.equal(normalizeEmail('Jose\u0301@example.com'), normalizeEmail('Jos\u00e9@example.com'));
  assert.throws(() => normalizeEmail(''), RangeError);
  assert.throws(() => normalizeEmail(5), TypeError);
  const store = await open();
  await store.exec('CREATE TABLE person (id TEXT PRIMARY KEY, email_norm TEXT NOT NULL UNIQUE)');
  await store.run('INSERT INTO person (id, email_norm) VALUES (?, ?)', [newId(), normalizeEmail('Ann@Example.com')]);
  await assert.rejects(
    store.run('INSERT INTO person (id, email_norm) VALUES (?, ?)', [newId(), normalizeEmail('ann@EXAMPLE.com')]),
    code('store_unique'),
  );
  await store.close();
});

test('ids are time-ordered text and timestamps are UTC ISO text', () => {
  const ids = Array.from({ length: 1000 }, () => newId());
  assert.deepEqual([...ids].sort(), ids);
  assert.equal(new Set(ids).size, 1000);
  assert.match(ids[0], /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.match(nowIso(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});
