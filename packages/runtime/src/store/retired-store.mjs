// Statement guard and wrapper for the retired SQLite file after cutover.
import { StoreError } from './errors.mjs';

export const ANCHOR_WRITE_TABLES = Object.freeze(['boot_record', 'boot_connection', 'boot_recovery']);
const READ_VERBS = new Set(['SELECT', 'EXPLAIN', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'PRAGMA']);
const WRITE_TARGET =
  /^(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+["`[]?([A-Za-z_][A-Za-z0-9_]*)/i;
const MUTATING_WORD = /\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX)\b/i;

/** @param {string} sql */
const refuse = (sql) => {
  const error = new StoreError(
    'store_retired',
    `the retired file accepts writes only to ${ANCHOR_WRITE_TABLES.join(', ')}`,
  );
  /** @type {any} */ (error).details = { sql: String(sql).slice(0, 60) };
  return error;
};

/** @param {string} sql */
export function checkStatement(sql) {
  const text = String(sql)
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .trim();
  for (const piece of text
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p !== '')) {
    const verb = /^[A-Za-z]+/.exec(piece)?.[0]?.toUpperCase();
    if (verb === undefined) throw refuse(sql);
    if (verb === 'PRAGMA') {
      if (piece.includes('=')) throw refuse(sql);
      continue;
    }
    if (verb === 'ATTACH' || verb === 'DETACH' || verb === 'VACUUM') throw refuse(sql);
    if (verb === 'WITH') {
      if (MUTATING_WORD.test(piece)) throw refuse(sql);
      continue;
    }
    if (READ_VERBS.has(verb)) continue;
    const table = WRITE_TARGET.exec(piece)?.[1]?.toLowerCase();
    if (table === undefined || !ANCHOR_WRITE_TABLES.includes(table)) throw refuse(sql);
  }
}

/** @param {any} raw */
export function createAnchorStore(raw) {
  let retired = false;
  /** @param {string} sql */
  const guard = (sql) => {
    if (retired) checkStatement(sql);
  };
  /** @param {any} tx */
  const wrapTx = (tx) => ({
    /** @param {string} sql */
    exec: async (sql) => {
      guard(sql);
      return tx.exec(sql);
    },
    /**
     * @param {string} sql
     * @param {unknown[]} [params]
     */
    run: async (sql, params) => {
      guard(sql);
      return tx.run(sql, params);
    },
    get: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => tx.get(sql, params),
    all: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => tx.all(sql, params),
    afterCommit: (/** @type {Function} */ fn) => tx.afterCommit?.(fn),
    get inTransaction() {
      return tx.inTransaction;
    },
  });
  return {
    get kind() {
      return raw.kind;
    },
    get path() {
      return raw.path;
    },
    get info() {
      return raw.info;
    },
    get hookFailures() {
      return raw.hookFailures;
    },
    /** @param {string} sql */
    exec: async (sql) => {
      guard(sql);
      return raw.exec(sql);
    },
    /**
     * @param {string} sql
     * @param {unknown[]} [params]
     */
    run: async (sql, params) => {
      guard(sql);
      return raw.run(sql, params);
    },
    get: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => raw.get(sql, params),
    all: (/** @type {string} */ sql, /** @type {unknown[]} */ params) => raw.all(sql, params),
    afterCommit: (/** @type {Function} */ fn) => raw.afterCommit?.(fn),
    close: () => raw.close(),
    /**
     * @param {(tx: any) => any} fn
     * @param {any} [options]
     */
    transaction: (fn, options) => raw.transaction(async (/** @type {any} */ tx) => fn(wrapTx(tx)), options),
    retire() {
      retired = true;
    },
    isRetired() {
      return retired;
    },
  };
}
