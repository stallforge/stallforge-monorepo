// Forward-only migration runner. Sources are { namespace, steps }: namespace is core, postgres or plugin:<name>, steps are
// [{ id: 'NNNN', name?, sql }]. Order: core, then postgres, then plugin namespaces by name, steps by id. Each step runs
// in its own transaction that first takes the engine lock strategy, then rereads the ledger, so a second instance waits
// and then sees what the first one applied.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StoreError } from './errors.mjs';
import { resolveTimeouts, strategyFor } from './lock-strategies.mjs';
import { nowIso } from './normalize.mjs';
import { findDialectProblems } from './portable.mjs';

export const CORE_NAMESPACE = 'core';
export const POSTGRES_NAMESPACE = 'postgres';
export const CORE_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/core/', import.meta.url));
export const POSTGRES_MIGRATIONS_DIR = fileURLToPath(new URL('../../migrations/postgres/', import.meta.url));
const FILE_NAME = /^(\d{4})_([a-z][a-z0-9_]*)\.sql$/;
const NAMESPACE = /^(core|postgres|plugin:[a-z][a-z0-9-]{0,62})$/;
const MAX_SQL_BYTES = 1_000_000;

// Line endings do not change a checksum.
export const checksumOf = (sql) => crypto.createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');

function loadMigrationSteps(dir) {
  const steps = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const match = FILE_NAME.exec(file);
    if (match === null) throw new StoreError('migration_invalid', `${file}: migration files are named NNNN_name.sql`);
    steps.push({ id: match[1], name: match[2], sql: fs.readFileSync(path.join(dir, file), 'utf8') });
  }
  return steps;
}

export function loadCoreMigrations(dir = CORE_MIGRATIONS_DIR) {
  return { namespace: CORE_NAMESPACE, steps: loadMigrationSteps(dir) };
}

export function loadPostgresMigrations(dir = POSTGRES_MIGRATIONS_DIR) {
  if (!fs.existsSync(dir)) return { namespace: POSTGRES_NAMESPACE, steps: [] };
  return { namespace: POSTGRES_NAMESPACE, steps: loadMigrationSteps(dir) };
}

function validateSource(source) {
  if (!NAMESPACE.test(source?.namespace ?? '')) {
    throw new StoreError(
      'migration_invalid',
      `namespace "${source?.namespace}" must be core, postgres or plugin:<name>`,
    );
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
    resolveTimeouts({
      lockTimeoutMs: step.lockTimeoutMs,
      statementTimeoutMs: step.statementTimeoutMs,
    });
    if (source.namespace !== POSTGRES_NAMESPACE) {
      const problems = findDialectProblems(step.sql);
      if (problems.length > 0) throw new StoreError('migration_not_portable', `${label}: ${problems.join('; ')}`);
    }
  }
}

function orderSources(sources) {
  const seen = new Set();
  for (const source of sources) {
    if (seen.has(source.namespace))
      throw new StoreError('migration_invalid', `namespace ${source.namespace} is listed twice`);
    seen.add(source.namespace);
  }
  const rank = (namespace) => {
    if (namespace === CORE_NAMESPACE) return 0;
    if (namespace === POSTGRES_NAMESPACE) return 1;
    return 2;
  };
  return [...sources].sort(
    (a, b) =>
      rank(a.namespace) - rank(b.namespace) || Number(a.namespace > b.namespace) - Number(a.namespace < b.namespace),
  );
}

function assertKnownApplied(store, namespace, steps) {
  return store.all('SELECT id FROM schema_migrations WHERE namespace = ?', [namespace]).then((rows) => {
    const known = new Set(steps.map((step) => step.id));
    const unknown = rows.map((row) => row.id).filter((id) => !known.has(id));
    if (unknown.length > 0) {
      throw new StoreError(
        'migration_unknown_applied',
        `the data was migrated by a newer build: ${namespace} migrations ${unknown.join(', ')} are applied but this build does not have them`,
      );
    }
  });
}

/**
 * Returns { applied: [{ namespace, id, name }], skipped: [{ namespace, reason }] } in the order the steps ran.
 * @param {{
 *   kind?: string,
 *   transaction: (fn: (tx: any) => any) => Promise<any>,
 *   all: (sql: string, params?: unknown[]) => Promise<any[]>,
 * }} store
 * @param {{
 *   sources?: Array<{ namespace: string, steps: Array<{ id: string, name?: string, sql: string, lockTimeoutMs?: number, statementTimeoutMs?: number }> }>,
 *   holder?: string,
 *   now?: () => string,
 *   lock?: string,
 *   timeouts?: { lockTimeoutMs?: number, statementTimeoutMs?: number },
 * }} [options]
 */
export async function runMigrations(
  store,
  { sources, holder = `pid-${process.pid}`, now = nowIso, lock, timeouts } = {},
) {
  const strategy = strategyFor(store, lock);
  const list = orderSources(sources ?? []);
  for (const source of list) validateSource(source);
  await store.transaction(async (tx) => {
    await strategy.bootstrap(tx);
  });
  for (const namespace of [CORE_NAMESPACE, POSTGRES_NAMESPACE]) {
    const source = list.find((entry) => entry.namespace === namespace);
    if (source && strategy.runsNamespace(namespace)) {
      await assertKnownApplied(store, namespace, source.steps);
    }
  }
  const applied = [];
  const skipped = [];
  for (const source of list) {
    if (!strategy.runsNamespace(source.namespace)) {
      skipped.push({ namespace: source.namespace, reason: 'postgres_only' });
      continue;
    }
    for (const step of source.steps) {
      const checksum = checksumOf(step.sql);
      const label = `${source.namespace} ${step.id}${step.name ? ` ${step.name}` : ''}`;
      const stepTimeouts = resolveTimeouts(timeouts, {
        lockTimeoutMs: step.lockTimeoutMs,
        statementTimeoutMs: step.statementTimeoutMs,
      });
      const done = await store.transaction(async (tx) => {
        await strategy.acquire(tx, { namespace: source.namespace, holder, now, timeouts: stepTimeouts });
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
          const detail = error instanceof Error ? error.message : String(error);
          throw new StoreError('migration_failed', `${label}: ${detail}`, { cause: error });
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
  return { applied, skipped };
}
