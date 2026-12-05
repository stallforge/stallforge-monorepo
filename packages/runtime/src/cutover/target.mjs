// openTarget factory used by the kernel cutover: migrate, insert, digest over the database plugin.
import { createProviderStore } from '../database/provider.mjs';
import {
  CORE_MIGRATIONS_DIR,
  loadCoreMigrations,
  loadPostgresMigrations,
  POSTGRES_MIGRATIONS_DIR,
  runMigrations,
} from '../store/migrate.mjs';
import { grantRuntimeRole } from '../tenancy/grants.mjs';
import { runScoped, TENANT_WIDE_STORE } from '../tenancy/scope.mjs';
import { TableDigest } from './checksum.mjs';

/**
 * @param {{
 *   callFor: (plugin: string, handler: string, input: object, options?: object) => Promise<any>,
 *   keyring?: any,
 *   sources?: any[],
 *   coreDir?: string,
 *   postgresDir?: string,
 * }} options
 */
export function makeOpenTarget({
  callFor,
  sources = [],
  coreDir = CORE_MIGRATIONS_DIR,
  postgresDir = POSTGRES_MIGRATIONS_DIR,
}) {
  /**
   * @param {any} connection
   * @param {string} [plugin]
   */
  return async function openTarget(connection, plugin = '') {
    if (typeof plugin !== 'string' || plugin === '') throw new TypeError('openTarget needs a plugin name');
    const call = (handler, input, options) => callFor(plugin, handler, { ...input, connection }, options);
    const ownerStore = await createProviderStore({
      call: (handler, input) => call(handler, { ...input, connection }),
      connection,
      role: 'owner',
    });
    const roleFromUrl = (url) => {
      try {
        const name = decodeURIComponent(new URL(url).username);
        return name === '' ? null : name;
      } catch {
        return null;
      }
    };
    /** @type {string | null} */
    let runtimeRole = null;
    try {
      const facts = await call('test_connection', { connection, role: 'owner' });
      const fromRuntime = roleFromUrl(connection?.runtime_url);
      const fromOwner = roleFromUrl(connection?.owner_url);
      const reported = facts?.runtime_role ?? facts?.facts?.runtime_role ?? null;
      // Prefer a dedicated runtime user from the connection when it differs from the owner.
      runtimeRole = fromRuntime && fromOwner && fromRuntime !== fromOwner ? fromRuntime : (reported ?? fromRuntime);
    } catch {
      runtimeRole = roleFromUrl(connection?.runtime_url);
    }

    const insertVia = async (table, rows, handle) => {
      if (rows.length === 0) return;
      const cols = table.columns.map((c) => c.name);
      const sql = `INSERT INTO "${table.name}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols
        .map(() => '?')
        .join(', ')})`;
      for (const row of rows) {
        await handle.run(
          sql,
          table.columns.map((col) => {
            const value = row[col.name];
            if (value === null || value === undefined) return null;
            if (col.type === 'integer') return String(value);
            return value;
          }),
        );
      }
    };

    return {
      plugin,
      connection,
      ownerCall: (handler, input) => call(handler, { ...input, connection, role: input?.role ?? 'owner' }),
      runtimeRole,
      ownerStore,
      async migrate({ coreOnly = false } = {}) {
        const migrationSources = coreOnly
          ? [loadCoreMigrations(coreDir), ...sources]
          : [loadCoreMigrations(coreDir), loadPostgresMigrations(postgresDir), ...sources];
        await runMigrations(ownerStore, { sources: migrationSources });
        if (!coreOnly && typeof runtimeRole === 'string' && runtimeRole !== '') {
          await grantRuntimeRole(
            (handler, input) => call(handler, { ...input, connection, role: input?.role ?? 'owner' }),
            runtimeRole,
          );
        }
      },
      async insertRows(table, rows, options = {}) {
        if (options.tx) return insertVia(table, rows, options.tx);
        if (table.scoped && rows.length > 0) {
          const groups = new Map();
          for (const row of rows) {
            const key = `${row.tenant_id}\0${row.store_id ?? TENANT_WIDE_STORE}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
          }
          for (const group of groups.values()) {
            const storeId = group[0].store_id ?? TENANT_WIDE_STORE;
            await runScoped(
              ownerStore,
              { tenant: group[0].tenant_id, store: storeId === TENANT_WIDE_STORE ? null : storeId },
              async (tx) => insertVia(table, group, tx),
            );
          }
          return;
        }
        await insertVia(table, rows, ownerStore);
      },
      async digestOf(table) {
        const digest = new TableDigest();
        if (!table.scoped) {
          const order = table.pks.map((p) => `"${p}"`).join(', ');
          const rows = await ownerStore.all(`SELECT * FROM "${table.name}" ORDER BY ${order}`);
          for (const row of rows) {
            const mapped = {};
            for (const col of table.columns) {
              let value = row[col.name];
              if (col.type === 'integer' && value !== null && value !== undefined) value = Number(value);
              mapped[col.name] = value === undefined ? null : value;
            }
            digest.add(table.columns, mapped);
          }
          return digest;
        }
        const pairs = await ownerStore.all(
          `SELECT DISTINCT tenant_id AS tenant, store_id AS store FROM "${table.name}" ORDER BY tenant_id, store_id`,
        );
        const order = table.pks.map((p) => `"${p}"`).join(', ');
        for (const pair of pairs) {
          const storeId = pair.store ?? TENANT_WIDE_STORE;
          await runScoped(
            ownerStore,
            { tenant: pair.tenant, store: storeId === TENANT_WIDE_STORE ? null : storeId },
            async (tx) => {
              const rows = await tx.all(
                `SELECT * FROM "${table.name}" WHERE tenant_id = ? AND store_id = ? ORDER BY ${order}`,
                [pair.tenant, storeId],
              );
              for (const row of rows) {
                const mapped = {};
                for (const col of table.columns) {
                  let value = row[col.name];
                  if (col.type === 'integer' && value !== null && value !== undefined) value = Number(value);
                  mapped[col.name] = value === undefined ? null : value;
                }
                digest.add(table.columns, mapped);
              }
            },
          );
        }
        return digest;
      },
      async openRuntimeStore() {
        return createProviderStore({
          call: (handler, input) => call(handler, { ...input, connection }),
          connection,
          role: 'runtime',
        });
      },
      async resetSequences() {
        const result = await ownerStore.all(
          `SELECT n.nspname AS schema, c.relname AS seq, a.attname AS col, t.relname AS table
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_depend d ON d.objid = c.oid AND d.deptype = 'a'
           JOIN pg_class t ON t.oid = d.refobjid
           JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
           WHERE c.relkind = 'S' AND n.nspname = current_schema()`,
        );
        for (const row of result) {
          const max = await ownerStore.get(`SELECT MAX("${row.col}") AS m FROM "${row.table}"`);
          const value = max?.m == null ? 1 : Number(max.m);
          await ownerStore.run(`SELECT setval(?, ?, true)`, [`${row.schema}.${row.seq}`, value]);
        }
      },
      async close() {
        await ownerStore.close().catch(() => {});
      },
    };
  };
}
