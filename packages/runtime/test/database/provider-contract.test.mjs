// Database slot suite and store-interface contract on SQLite and the PostgreSQL provider store.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runSlotSuite } from '#sdk/slot-suites';
import { openSystemStore } from '../../src/store/sqlite-store.mjs';
import { pgEnv } from '../support/pg-env.mjs';
import { newProviderStore, openSlot, scratchDatabase } from './pg-slot.mjs';

const PLACEHOLDER = 'postgresql://app_runtime@db.invalid:5432/shop';

const withUser = (url, user, password = '') => {
  const next = new URL(url);
  next.username = user;
  next.password = password;
  return next.toString();
};
const withDatabase = (url, name) => {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
};
const quote = (name) => `"${String(name).replaceAll('"', '""')}"`;

const casesOf = (_name, open) => {
  const ids = [];
  return {
    ids,
    async run() {
      const store = await open();
      try {
        await store.exec(`CREATE TABLE items (
  id TEXT PRIMARY KEY,
  note TEXT NOT NULL,
  n INTEGER NOT NULL
)`);
        ids.push('exec-run-get-all');
        assert.equal((await store.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['a', 'one', 1])).changes, 1);
        assert.deepEqual(await store.get('SELECT id, n FROM items WHERE id = ?', ['a']), { id: 'a', n: 1 });
        assert.deepEqual(await store.all('SELECT id FROM items'), [{ id: 'a' }]);

        ids.push('transaction-commit');
        await store.transaction(async (tx) => {
          await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['b', 'two', 2]);
        });
        assert.deepEqual(
          (await store.all('SELECT id FROM items ORDER BY id')).map((row) => row.id),
          ['a', 'b'],
        );

        ids.push('transaction-rollback-on-throw');
        const failure = new Error('rollback me');
        await assert.rejects(
          store.transaction(async (tx) => {
            await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['c', 'gone', 3]);
            throw failure;
          }),
          (error) => error === failure,
        );
        assert.deepEqual(
          (await store.all('SELECT id FROM items ORDER BY id')).map((row) => row.id),
          ['a', 'b'],
        );

        ids.push('after-commit');
        const seen = [];
        await store.transaction(async (tx) => {
          tx.afterCommit(() => seen.push('ok'));
          await tx.run('INSERT INTO items (id, note, n) VALUES (?, ?, ?)', ['d', 'd', 4]);
        });
        assert.deepEqual(seen, ['ok']);

        ids.push('nested-failure');
        await store.transaction(async () => {
          await assert.rejects(
            store.transaction(async () => {}),
            (error) => error.code === 'store_misuse',
          );
        });

        ids.push('close');
        await store.close();
        await assert.rejects(store.get('SELECT 1 AS one'), (error) => error.code === 'store_closed');
      } finally {
        await store.close().catch(() => undefined);
      }
    },
  };
};

test('the database slot suite passes against the built PostgreSQL bundle', { timeout: 120000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const id = randomBytes(6).toString('hex');
  const owner = `own_${id}`;
  const runtime = `rt_${id}`;
  // Password auth servers (local shared PG) need a password; trust-auth CI may use empty.
  const ownerPw = randomBytes(12).toString('hex');
  const runtimePw = randomBytes(12).toString('hex');
  const admin = database.connection;
  const adminSql = (sql) => slot.call('query', { connection: admin, role: 'owner', sql, params: [], mode: 'run' });
  await adminSql(`CREATE ROLE ${quote(owner)} LOGIN PASSWORD '${ownerPw}'`);
  await adminSql(`CREATE ROLE ${quote(runtime)} LOGIN PASSWORD '${runtimePw}'`);
  await adminSql(`ALTER DATABASE ${quote(database.name)} OWNER TO ${quote(owner)}`);
  await adminSql(`GRANT CONNECT ON DATABASE ${quote(database.name)} TO ${quote(runtime)}`);
  const ownerConn = {
    runtime_url: withUser(withDatabase(env.url, database.name), owner, ownerPw),
    owner_url: withUser(withDatabase(env.url, database.name), owner, ownerPw),
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  await slot.call('query', {
    connection: ownerConn,
    role: 'owner',
    sql: `ALTER SCHEMA public OWNER TO ${quote(owner)}; GRANT USAGE ON SCHEMA public TO ${quote(runtime)}`,
    params: [],
    mode: 'run',
  });
  const connection = {
    runtime_url: withUser(withDatabase(env.url, database.name), runtime, runtimePw),
    owner_url: withUser(withDatabase(env.url, database.name), owner, ownerPw),
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  t.after(async () => {
    await database.drop().catch(() => undefined);
    await adminSql(`DROP ROLE IF EXISTS ${quote(runtime)}`).catch(() => undefined);
    await adminSql(`DROP ROLE IF EXISTS ${quote(owner)}`).catch(() => undefined);
    await slot.close().catch(() => undefined);
  });
  const dir = path.dirname(env.bundle);
  const report = await runSlotSuite('database', dir, {
    inputDefaults: { connection },
    scanProfile: 'database-driver',
    afterLoad: (loaded) => {
      const handlers = loaded.plugin.module.handlers;
      if (handlers.test_connection.wrapped) return;
      const inner = handlers.test_connection;
      handlers.test_connection = Object.assign(
        (input, ...rest) =>
          inner(
            input?.connection?.runtime_url === PLACEHOLDER && input.connection.tls_mode === 'verify-full'
              ? { ...input, connection }
              : input,
            ...rest,
          ),
        { wrapped: true },
      );
    },
  });
  assert.equal(report.ok, true, failures(report).join('\n'));
});

test('store contract case ids match on SQLite and PostgreSQL', { timeout: 120000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }

  const sqlite = casesOf('sqlite', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-contract-'));
    const store = await openSystemStore({ filePath: path.join(dir, 'system.db'), onHookError: () => {} });
    const originalClose = store.close.bind(store);
    store.close = async () => {
      await originalClose();
      fs.rmSync(dir, { recursive: true, force: true });
    };
    return store;
  });

  const postgres = casesOf('postgres', async () => {
    const opened = await newProviderStore(t, { onHookError: () => {} });
    return opened.store;
  });

  await sqlite.run();
  await postgres.run();
  assert.deepEqual(postgres.ids, sqlite.ids);
});

test('a store whose transaction commits on throw fails the contract', { timeout: 60000 }, async () => {
  const rows = new Map();
  let closed = false;
  const refuseClosed = () => {
    if (closed) throw Object.assign(new Error('closed'), { code: 'store_closed' });
  };
  const broken = {
    hookFailures: 0,
    async exec() {
      refuseClosed();
    },
    async run(sql, params = []) {
      refuseClosed();
      if (/INSERT INTO items/i.test(sql)) rows.set(params[0], { id: params[0], note: params[1], n: params[2] });
      return { changes: 1 };
    },
    async get(sql, params = []) {
      refuseClosed();
      if (/WHERE id/i.test(sql)) return rows.get(params[0]) ?? null;
      return null;
    },
    async all() {
      refuseClosed();
      return [...rows.values()].sort((a, b) => a.id.localeCompare(b.id));
    },
    async transaction(fn) {
      refuseClosed();
      // Deliberately broken: keeps writes and swallows the throw (commits on throw).
      try {
        await fn({
          inTransaction: true,
          exec: (...args) => broken.exec(...args),
          run: (...args) => broken.run(...args),
          get: (...args) => broken.get(...args),
          all: (...args) => broken.all(...args),
          afterCommit() {},
        });
      } catch {
        /* ignore — leaves the write committed */
      }
    },
    async close() {
      closed = true;
    },
  };
  const suite = casesOf('broken', async () => broken);
  await assert.rejects(suite.run());
});

test('PG_REQUIRED=1 with a missing variable fails instead of skipping', () => {
  const previous = {
    PG_PLUGIN_BUNDLE: process.env.PG_PLUGIN_BUNDLE,
    PG_TEST_URL: process.env.PG_TEST_URL,
    PG_REQUIRED: process.env.PG_REQUIRED,
  };
  try {
    delete process.env.PG_PLUGIN_BUNDLE;
    delete process.env.PG_TEST_URL;
    process.env.PG_REQUIRED = '1';
    assert.throws(
      () => pgEnv({ required: true }),
      (error) => {
        assert.equal(error.code, 'pg_required');
        assert.match(error.message, /PG_PLUGIN_BUNDLE|PG_TEST_URL/);
        return true;
      },
    );
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

function failures(report) {
  return report.results
    .filter((item) => item.status !== 'pass')
    .map((item) => `${item.part}/${item.id ?? item.name}: ${item.message ?? item.status}`);
}
