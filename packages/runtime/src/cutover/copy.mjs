// Plan, copy and digest system tables from the SQLite anchor onto a PostgreSQL target.

import { runScoped, TENANT_WIDE_STORE } from '../tenancy/scope.mjs';
import { TableDigest } from './checksum.mjs';
import { CutoverError } from './errors.mjs';

const SKIP = new Set([
  'schema_migrations',
  'migration_lock',
  'cutover_ledger',
  'system_generation',
  'boot_connection',
  'boot_recovery',
]);
const MAP = { INTEGER: 'integer', BIGINT: 'integer', TEXT: 'text' };

function mapType(declared) {
  const key = String(declared ?? 'TEXT').toUpperCase();
  if (!(key in MAP)) throw new CutoverError('unsupported_type', `column type ${declared} is not supported`);
  return MAP[key];
}

function checkInt(value) {
  if (typeof value === 'bigint') {
    if (value > 9007199254740991n || value < -9007199254740991n)
      throw new CutoverError('unsafe_integer', 'an integer above 2^53 cannot be copied');
    return Number(value);
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value))
    throw new CutoverError('unsafe_integer', 'an integer above 2^53 cannot be copied');
  return value;
}

export async function planTables(anchor) {
  const names = (
    await anchor.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  ).map((row) => row.name);
  for (const name of names.filter((n) => n.startsWith('p_'))) {
    const count = await anchor.get(`SELECT COUNT(*) AS n FROM "${name}"`);
    if (Number(count.n) > 0)
      throw new CutoverError('plugin_data_present', `plugin table ${name} still has rows`, { table: name });
  }
  const system = names.filter((n) => !SKIP.has(n) && !n.startsWith('p_'));
  const deps = new Map();
  for (const name of system) {
    const fks = await anchor.all(`PRAGMA foreign_key_list("${name}")`);
    deps.set(
      name,
      fks.map((fk) => fk.table).filter((table) => system.includes(table)),
    );
  }
  const ordered = [];
  const seen = new Set();
  const visiting = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    if (visiting.has(name)) throw new CutoverError('precondition', `foreign key cycle involving ${name}`);
    visiting.add(name);
    for (const dep of deps.get(name) ?? []) visit(dep);
    visiting.delete(name);
    seen.add(name);
    ordered.push(name);
  };
  for (const name of system) visit(name);

  const tables = [];
  for (const name of ordered) {
    const info = await anchor.all(`PRAGMA table_info("${name}")`);
    const columns = info.map((col) => ({
      name: col.name,
      type: mapType(col.type),
      pk: Number(col.pk) > 0,
      notnull: Number(col.notnull) === 1,
    }));
    const pks = columns.filter((c) => c.pk).map((c) => c.name);
    if (pks.length === 0) throw new CutoverError('precondition', `table ${name} has no primary key`);
    const count = await anchor.get(`SELECT COUNT(*) AS n FROM "${name}"`);
    const rows = Number(count.n);
    const sample = await anchor.all(`SELECT * FROM "${name}" LIMIT 50`);
    for (const row of sample) {
      for (const col of columns) if (col.type === 'integer') checkInt(row[col.name]);
    }
    tables.push({
      name,
      columns,
      pks,
      rows,
      scoped:
        columns.some((c) => c.name === 'tenant_id' && c.notnull) &&
        columns.some((c) => c.name === 'store_id' && c.notnull),
    });
  }
  return { tables };
}

/**
 * @param {any} anchor
 * @param {any} table
 * @param {{ after?: any[] | null, limit: number, scope?: { tenant: string, store: string } | null }} options
 */
async function pageRows(anchor, table, { after = null, limit, scope = null }) {
  const order = table.pks.map((p) => `"${p}"`).join(', ');
  const scopePred = scope === null ? '' : `tenant_id = ? AND store_id = ?${after === null ? '' : ' AND '}`;
  const scopeParams = scope === null ? [] : [scope.tenant, scope.store];
  if (after === null) {
    const where = scope === null ? '' : `WHERE ${scopePred}`;
    return anchor.all(`SELECT * FROM "${table.name}" ${where} ORDER BY ${order} LIMIT ?`, [...scopeParams, limit]);
  }
  const preds = table.pks.map((p) => `"${p}"`).join(', ');
  const marks = table.pks.map(() => '?').join(', ');
  const where =
    scope === null
      ? `WHERE (${preds}) > (${marks})`
      : `WHERE tenant_id = ? AND store_id = ? AND (${preds}) > (${marks})`;
  return anchor.all(`SELECT * FROM "${table.name}" ${where} ORDER BY ${order} LIMIT ?`, [
    ...scopeParams,
    ...after,
    limit,
  ]);
}

function mapRow(table, row) {
  const out = {};
  for (const col of table.columns) {
    let value = row[col.name];
    if (col.type === 'integer' && value !== null && value !== undefined) value = checkInt(value);
    out[col.name] = value === undefined ? null : value;
  }
  return out;
}

async function scopesFor(anchor, table) {
  if (!table.scoped) return [null];
  const pairs = await anchor.all(
    `SELECT DISTINCT tenant_id AS tenant, store_id AS store FROM "${table.name}" ORDER BY tenant_id, store_id`,
  );
  return pairs.map((row) => ({
    tenant: row.tenant,
    store: row.store === null || row.store === undefined ? TENANT_WIDE_STORE : row.store,
  }));
}

/**
 * @param {{
 *   anchor: any,
 *   target: any,
 *   table: any,
 *   chunkRows?: number,
 *   onChunk?: (chunk: number, copied: number) => Promise<void> | void,
 * }} input
 */
export async function copyTable({ anchor, target, table, chunkRows = 500, onChunk = async () => {} }) {
  let copied = 0;
  const maxParams = 60_000;
  const page = Math.max(1, Math.min(chunkRows, Math.floor(maxParams / Math.max(1, table.columns.length))));
  for (const scope of await scopesFor(anchor, table)) {
    let after = null;
    for (;;) {
      const rows = await pageRows(anchor, table, { after, limit: page, scope });
      if (rows.length === 0) break;
      const mapped = rows.map((row) => mapRow(table, row));
      if (scope === null) {
        await target.insertRows(table, mapped);
      } else {
        // normalizeScope rejects a literal "-", so tenant-wide rows pass store: null.
        const runScope = {
          tenant: scope.tenant,
          store: scope.store === TENANT_WIDE_STORE ? null : scope.store,
        };
        if (typeof target.insertRowsScoped === 'function') {
          await target.insertRowsScoped(table, mapped, runScope);
        } else if (target.ownerStore) {
          await runScoped(target.ownerStore, runScope, async (tx) => {
            await target.insertRows(table, mapped, { tx });
          });
        } else {
          await target.insertRows(table, mapped, { scope: runScope });
        }
      }
      copied += mapped.length;
      after = table.pks.map((p) => rows[rows.length - 1][p]);
      await onChunk(mapped.length, copied);
      await new Promise((resolve) => setImmediate(resolve));
      if (rows.length < page) break;
    }
  }
  return copied;
}

export async function sourceDigest(anchor, table) {
  const digest = new TableDigest();
  for (const scope of await scopesFor(anchor, table)) {
    let after = null;
    for (;;) {
      const rows = await pageRows(anchor, table, { after, limit: 500, scope });
      if (rows.length === 0) break;
      for (const row of rows) digest.add(table.columns, mapRow(table, row));
      after = table.pks.map((p) => rows[rows.length - 1][p]);
      if (rows.length < 500) break;
    }
  }
  return digest;
}

export async function resetSequences(target) {
  if (typeof target.resetSequences === 'function') return target.resetSequences();
}
