// The system store on node:sqlite. This is the only module that imports node:sqlite.
// Every method returns a promise so a PostgreSQL adapter can replace this one. SQL uses ? placeholders.
// Operations outside a transaction wait for a running transaction. Inside a transaction use the handle that
// transaction() passes in: a call on the store itself from inside would wait for itself, so it fails instead.
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { mapSqliteError, StoreError } from './errors.mjs';

const CACHE_MAX = 256;
const context = new AsyncLocalStorage();

function checkParams(params) {
  if (!Array.isArray(params)) throw new StoreError('store_misuse', 'parameters must be an array');
  params.forEach((value, index) => {
    const ok =
      value === null ||
      (typeof value === 'number' && Number.isFinite(value)) ||
      ['string', 'bigint'].includes(typeof value) ||
      value instanceof Uint8Array;
    if (!ok) {
      const kind = value === undefined ? 'undefined' : typeof value;
      throw new StoreError(
        'store_misuse',
        `parameter ${index + 1} is ${kind}; pass null, text, a finite number, a bigint or bytes`,
      );
    }
  });
  return params;
}

const plain = (row) => (row === undefined || row === null ? null : { ...row });

export async function openSystemStore({ dataDir, filePath, busyTimeoutMs = 5000, onHookError = () => {} } = {}) {
  const target = filePath ?? (dataDir ? path.join(dataDir, 'system.db') : null);
  if (target === null) throw new StoreError('store_misuse', 'open the store with a dataDir or a filePath');
  const memory = target === ':memory:';
  if (!memory) fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const waitMs = Math.max(0, Math.trunc(Number(busyTimeoutMs)));
  const deadline = Date.now() + waitMs;
  let db;
  let lastBusy;
  // Opening and switching to WAL can race another process; retry while the busy budget remains.
  for (;;) {
    try {
      db = new DatabaseSync(target);
      if (!memory) fs.chmodSync(target, 0o600);
      db.exec(`PRAGMA busy_timeout = ${waitMs}`);
      const mode = db.prepare('PRAGMA journal_mode = WAL').get();
      if (!memory && String(mode?.journal_mode).toLowerCase() !== 'wal') {
        throw new StoreError(
          'store_failed',
          `the file system did not accept write-ahead logging (got ${mode?.journal_mode})`,
        );
      }
      db.exec('PRAGMA synchronous = FULL');
      db.exec('PRAGMA foreign_keys = ON');
      break;
    } catch (error) {
      try {
        db?.close();
      } catch {
        // nothing was opened
      }
      db = undefined;
      const mapped = mapSqliteError(error);
      if (mapped.code !== 'store_busy' || Date.now() >= deadline) throw mapped;
      lastBusy = mapped;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (db === undefined) throw lastBusy ?? new StoreError('store_busy', 'the system store is locked by another writer');

  const cache = new Map();
  let closed = false;
  let tail = Promise.resolve();
  const lane = (task) => {
    const run = tail.then(task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const prepare = (sql) => {
    let statement = cache.get(sql);
    if (statement === undefined) {
      statement = db.prepare(sql);
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(sql, statement);
    }
    return statement;
  };
  const guard = () => {
    if (closed) throw new StoreError('store_closed', 'the system store is closed');
  };
  const direct = {
    exec(sql) {
      guard();
      try {
        db.exec(sql);
      } catch (error) {
        throw mapSqliteError(error);
      }
    },
    run(sql, params = []) {
      guard();
      try {
        const result = prepare(sql).run(...checkParams(params));
        return { changes: Number(result.changes) };
      } catch (error) {
        throw mapSqliteError(error);
      }
    },
    get(sql, params = []) {
      guard();
      try {
        return plain(prepare(sql).get(...checkParams(params)));
      } catch (error) {
        throw mapSqliteError(error);
      }
    },
    all(sql, params = []) {
      guard();
      try {
        return prepare(sql)
          .all(...checkParams(params))
          .map(plain);
      } catch (error) {
        throw mapSqliteError(error);
      }
    },
  };

  const insideTransaction = () => {
    const active = context.getStore();
    return active !== undefined && active.store === store && active.live;
  };
  const outside =
    (name) =>
    (...args) => {
      if (insideTransaction()) {
        return Promise.reject(
          new StoreError('store_misuse', `store.${name} was called inside a transaction; use the transaction handle`),
        );
      }
      return lane(() => direct[name](...args));
    };

  async function transaction(fn, _options = {}) {
    if (insideTransaction()) {
      throw new StoreError('store_misuse', 'nested transactions are not supported; pass the transaction handle down');
    }
    const { result, hooks } = await lane(async () => {
      guard();
      try {
        db.exec('BEGIN IMMEDIATE');
      } catch (error) {
        throw mapSqliteError(error);
      }
      const state = { store, live: true };
      const pending = [];
      const bound =
        (name) =>
        async (...args) => {
          if (!state.live) throw new StoreError('store_closed', 'the transaction is finished');
          return direct[name](...args);
        };
      const tx = Object.freeze({
        inTransaction: true,
        exec: bound('exec'),
        run: bound('run'),
        get: bound('get'),
        all: bound('all'),
        afterCommit(hook) {
          if (!state.live) throw new StoreError('store_closed', 'the transaction is finished');
          pending.push(hook);
        },
      });
      try {
        const value = await context.run(state, () => fn(tx));
        try {
          db.exec('COMMIT');
        } catch (error) {
          throw mapSqliteError(error);
        }
        state.live = false;
        return { result: value, hooks: pending };
      } catch (error) {
        state.live = false;
        try {
          db.exec('ROLLBACK');
        } catch {
          // the engine already rolled back
        }
        throw error;
      }
    });
    for (const hook of hooks) {
      try {
        await hook();
      } catch (error) {
        store.hookFailures += 1;
        onHookError(error);
      }
    }
    return result;
  }

  const store = {
    kind: 'sqlite',
    path: target,
    info: { engine: 'sqlite', version: direct.get('SELECT sqlite_version() AS version').version },
    hookFailures: 0,
    exec: outside('exec'),
    run: outside('run'),
    get: outside('get'),
    all: outside('all'),
    transaction,
    async close() {
      if (closed) return;
      await lane(() => undefined);
      if (closed) return;
      closed = true;
      try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // another reader may hold the log; it is replayed on the next open
      }
      cache.clear();
      db.close();
    },
  };
  return store;
}
