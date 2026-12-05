// Forward-only migration runner. Sources are { namespace, steps }: namespace is core or plugin:<name>, steps are
// [{ id: 'NNNN', name?, sql }]. Order: core first, then plugin namespaces by name, steps by id. Each step runs in its
// own BEGIN IMMEDIATE transaction that first writes the lock row (the place where a PostgreSQL adapter takes an advisory
// lock), then rereads the ledger, so a second instance waits and then sees what the first one applied.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreError } from './errors.mjs';
import { nowIso } from './normalize.mjs';
import { findDialectProblems } from './portable.mjs';

export const CORE_NAMESPACE = 'core';
export const CORE_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/core/', import.meta.url));
const FILE_NAME = /^(\d{4})_([a-z][a-z0-9_]*)\.sql$/;
const NAMESPACE = /^(core|plugin:[a-z][a-z0-9-]{0,62})$/;
const MAX_SQL_BYTES = 1_000_000;

const BOOTSTRAP = [
  `CREATE TABLE IF NOT EXISTS schema_migrations (
  namespace TEXT NOT NULL,
  id TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  PRIMARY KEY (namespace, id)
)`,
  `CREATE TABLE IF NOT EXISTS migration_lock (
  id INTEGER PRIMARY KEY,
  holder TEXT,
  taken_at TEXT
)`,
  'INSERT INTO migration_lock (id, holder, taken_at) SELECT 1, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM migration_lock WHERE id = 1)',
];

// Line endings do not change a checksum.
export const checksumOf = (sql) => crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

export function loadCoreMigrations(dir = CORE_MIGRATIONS_DIR) {
  const steps = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const match = FILE_NAME.exec(file);
    if (match === null) throw new StoreError('migration_invalid', `${file}: migration files are named NNNN_name.sql`);
    steps.push({ id: match[1], name: match[2], sql: fs.readFileSync(path.join(dir, file), 'utf8') });
  }
  return { namespace: CORE_NAMESPACE, steps };
}

function validateSource(source) {
  if (!NAMESPACE.test(source?.namespace ?? '')) {
    throw new StoreError('migration_invalid', `namespace "${source?.namespace}" must be core or plugin:<name>`);
  }
  let previous = '';
  for (const step of source.steps ?? []) {
    const label = `${source.namespace} ${step.id}`;
    if (!/^\d{4}$/.test(step.id ?? ''))
      throw new StoreError('migration_invalid', `${label}: the id must be four digits`);
    if (step.id <= previous) {
      throw new StoreError('migration_invalid', `${label}: ids must be strictly ascending (found after ${previous})`);
    }
    previous = step.id;
    if (typeof step.sql !== 'string' || step.sql.trim() === '' || step.sql.length > MAX_SQL_BYTES) {
      throw new StoreError('migration_invalid', `${label}: the SQL text is missing or too long`);
    }
    const problems = findDialectProblems(step.sql);
    if (problems.length > 0) throw new StoreError('migration_not_portable', `${label}: ${problems.join('; ')}`);
  }
}

function orderSources(sources) {
  const seen = new Set();
  for (const source of sources) {
    if (seen.has(source.namespace))
      throw new StoreError('migration_invalid', `namespace ${source.namespace} is listed twice`);
    seen.add(source.namespace);
  }
  const rank = (source) => (source.namespace === CORE_NAMESPACE ? 0 : 1);
  return [...sources].sort(
    (a, b) => rank(a) - rank(b) || Number(a.namespace > b.namespace) - Number(a.namespace < b.namespace),
  );
}

// Returns { applied: [{ namespace, id, name }] } in the order the steps ran.
export async function runMigrations(store, { sources, holder = `pid-${process.pid}`, now = nowIso } = {}) {
  const list = orderSources(sources ?? []);
  for (const source of list) validateSource(source);
  await store.transaction(async (tx) => {
    for (const sql of BOOTSTRAP) await tx.exec(sql);
  });
  const core = list.find((source) => source.namespace === CORE_NAMESPACE);
  if (core) {
    const rows = await store.all('SELECT id FROM schema_migrations WHERE namespace = ?', [CORE_NAMESPACE]);
    const known = new Set(core.steps.map((step) => step.id));
    const unknown = rows.map((row) => row.id).filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new StoreError(
        'migration_unknown_applied',
        `the data was migrated by a newer build: core migrations ${unknown.join(', ')} are applied but this build does not have them`,
      );
    }
  }
  const applied = [];
  for (const source of list) {
    for (const step of source.steps) {
      const checksum = checksumOf(step.sql);
      const label = `${source.namespace} ${step.id}${step.name ? ` ${step.name}` : ''}`;
      const done = await store.transaction(async (tx) => {
        await tx.run('UPDATE migration_lock SET holder = ?, taken_at = ? WHERE id = 1', [holder, now()]);
        const row = await tx.get('SELECT checksum FROM schema_migrations WHERE namespace = ? AND id = ?', [
          source.namespace,
          step.id,
        ]);
        if (row !== null) {
          if (row.checksum !== checksum) {
            throw new StoreError(
              'migration_checksum_mismatch',
              `${label}: the file changed after it was applied; applied migrations are never edited`,
            );
          }
          return false;
        }
        const newest = await tx.get('SELECT MAX(id) AS id FROM schema_migrations WHERE namespace = ?', [
          source.namespace,
        ]);
        if (newest.id !== null && newest.id > step.id) {
          throw new StoreError(
            'migration_out_of_order',
            `${label}: ${newest.id} is already applied, so a pending step with a lower id cannot run`,
          );
        }
        try {
          await tx.exec(step.sql);
        } catch (error) {
          throw new StoreError('migration_failed', `${label}: ${error.message}`, { cause: error });
        }
        await tx.run('INSERT INTO schema_migrations (namespace, id, checksum, applied_at) VALUES (?, ?, ?, ?)', [
          source.namespace,
          step.id,
          checksum,
          now(),
        ]);
        return true;
      });
      if (done) applied.push({ namespace: source.namespace, id: step.id, name: step.name ?? null });
    }
  }
  return { applied };
}
