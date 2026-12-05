// How the migration runner serializes steps. sqlite-row writes a lock row inside the step transaction (the single writer
// does the rest). pg-xact takes a transaction-level advisory lock and sets timeouts for that transaction only, so it is
// safe behind a pooler in transaction mode: nothing lives on a session, nothing outlives the step.
import crypto from 'node:crypto';
import { StoreError } from './errors.mjs';

export const TIMEOUT_DEFAULTS = Object.freeze({ lockTimeoutMs: 5000, statementTimeoutMs: 30_000 });
export const TIMEOUT_CAPS = Object.freeze({ lockTimeoutMs: 60_000, statementTimeoutMs: 300_000 });

export const LEDGER_SQL = `CREATE TABLE IF NOT EXISTS schema_migrations (
  namespace TEXT NOT NULL,
  id TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (namespace, id)
)`;

/** A signed 64-bit decimal text derived from the source namespace; one lock per namespace. */
export function lockKeyFor(namespace) {
  const digest = crypto.createHash('sha256').update(`migrations:${namespace}`).digest();
  return BigInt.asIntN(64, digest.readBigUInt64BE(0)).toString();
}

/** Defaults, then each layer (source options, step fields); a value outside 1..cap is a migration error. */
export function resolveTimeouts(...layers) {
  const out = { ...TIMEOUT_DEFAULTS };
  for (const layer of layers) {
    for (const key of Object.keys(TIMEOUT_DEFAULTS)) {
      const value = layer?.[key];
      if (value === undefined) continue;
      if (!Number.isInteger(value) || value < 1 || value > TIMEOUT_CAPS[key]) {
        throw new StoreError('migration_invalid', `${key} must be a whole number from 1 to ${TIMEOUT_CAPS[key]}`);
      }
      out[key] = value;
    }
  }
  return out;
}

export const LOCK_STRATEGIES = Object.freeze({
  'sqlite-row': Object.freeze({
    name: 'sqlite-row',
    runsNamespace: (namespace) => namespace !== 'postgres',
    async bootstrap(tx) {
      await tx.exec(LEDGER_SQL);
      await tx.exec(
        'CREATE TABLE IF NOT EXISTS migration_lock (\n  id INTEGER PRIMARY KEY,\n  holder TEXT,\n  taken_at TEXT\n)',
      );
      await tx.exec(
        'INSERT INTO migration_lock (id, holder, taken_at) SELECT 1, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM migration_lock WHERE id = 1)',
      );
    },
    async acquire(tx, { holder, now }) {
      await tx.run('UPDATE migration_lock SET holder = ?, taken_at = ? WHERE id = 1', [holder, now()]);
    },
  }),
  'pg-xact': Object.freeze({
    name: 'pg-xact',
    runsNamespace: () => true,
    async bootstrap(tx) {
      await tx.get('SELECT pg_advisory_xact_lock(?) AS locked', [lockKeyFor('bootstrap')]);
      await tx.exec(LEDGER_SQL);
    },
    async acquire(tx, { namespace, timeouts }) {
      await tx.get('SELECT set_config(?, ?, true) AS lock_timeout, set_config(?, ?, true) AS statement_timeout', [
        'lock_timeout',
        `${timeouts.lockTimeoutMs}ms`,
        'statement_timeout',
        `${timeouts.statementTimeoutMs}ms`,
      ]);
      await tx.get('SELECT pg_advisory_xact_lock(?) AS locked', [lockKeyFor(namespace)]);
    },
  }),
});

export function strategyFor(store, requested) {
  const name = requested ?? (store?.kind === 'postgres' ? 'pg-xact' : 'sqlite-row');
  const found = LOCK_STRATEGIES[name];
  if (found === undefined) throw new StoreError('migration_invalid', `unknown lock strategy ${String(name)}`);
  return found;
}
