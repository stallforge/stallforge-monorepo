#!/usr/bin/env node
import { TableDigest } from '../../src/cutover/checksum.mjs';
// Child process for the cutover crash matrix. Settings arrive as JSON on argv[2].
import { createCutover } from '../../src/cutover/engine.mjs';
import { createProviderStore } from '../../src/database/provider.mjs';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createGatedStore } from '../../src/gate/gated-store.mjs';
import { Keyring } from '../../src/secrets/keyring.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import {
  CORE_MIGRATIONS_DIR,
  loadCoreMigrations,
  loadPostgresMigrations,
  POSTGRES_MIGRATIONS_DIR,
  runMigrations,
} from '../../src/store/migrate.mjs';
import { createAnchorStore } from '../../src/store/retired-store.mjs';
import { grantRuntimeRole } from '../../src/tenancy/grants.mjs';
import { runScoped, TENANT_WIDE_STORE } from '../../src/tenancy/scope.mjs';
import { openSlot } from '../database/pg-slot.mjs';
import { independentDigest } from './helpers.mjs';

const settings = JSON.parse(process.argv[2] ?? '{}');
const { dataDir, connection, plugin, point, keyEntry, runtimeRole, auditRows = 2000, chunkRows = 200 } = settings;

const send = (msg) => {
  if (typeof process.send === 'function') process.send(msg);
};

const keyring = new Keyring({ id: keyEntry.id, key: Buffer.from(keyEntry.key, 'base64') });
const { store: raw } = await prepareSystemStore({ dataDir });
const anchor = createAnchorStore(raw);
const gate = createWriteGate({ drainMs: 2_000 });
const gated = createGatedStore(raw, { gate });

for (const kind of ['session', 'counter', 'lockout', 'audit', 'tick']) {
  (async () => {
    let n = 0;
    for (;;) {
      n += 1;
      const id = `${kind}-${n}`;
      try {
        if (kind === 'audit') {
          await gated.run(
            `INSERT INTO audit_log (id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id)
             VALUES (?, ?, 'system', 'crash', 'crash.write', 'audit', NULL, NULL, 'success', '{}', NULL)`,
            [id, new Date().toISOString()],
          );
        } else if (kind === 'tick') {
          await gated.run(
            `INSERT INTO job_ticks (job_key, tick, ran_at, runner) VALUES ('crash', ?, ?, 'child')
             ON CONFLICT(job_key, tick) DO UPDATE SET ran_at = excluded.ran_at`,
            [id, new Date().toISOString()],
          );
        } else if (kind === 'session') {
          await gated.run(`UPDATE sessions SET last_seen_at = ? WHERE id = 'sess-1'`, [new Date().toISOString()]);
        } else {
          await gated.run(
            `INSERT INTO lock_leases (tenant_id, store_id, name, owner, token, expires_at) VALUES ('platform', 'platform', ?, 'child', ?, ?)
             ON CONFLICT(tenant_id, store_id, name) DO UPDATE SET token = excluded.token, expires_at = excluded.expires_at`,
            [kind, id, '2099-01-01T00:00:00.000Z'],
          );
        }
        send({ type: 'ack', kind, id });
      } catch {
        // refused during the hold
      }
      await new Promise((r) => setTimeout(r, 5));
    }
  })();
}

const slot = await openSlot();

async function openTarget(descriptor = connection) {
  const ownerStore = await createProviderStore({
    call: (handler, input) => slot.call(handler, { ...input, connection: descriptor }),
    connection: descriptor,
    role: 'owner',
  });
  const insertVia = async (table, rows, handle) => {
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
    ownerCall: (handler, input) =>
      slot.call(handler, { ...input, connection: descriptor, role: input?.role ?? 'owner' }),
    ownerStore,
    async migrate({ coreOnly = false } = {}) {
      const sources = coreOnly
        ? [loadCoreMigrations(CORE_MIGRATIONS_DIR)]
        : [loadCoreMigrations(CORE_MIGRATIONS_DIR), loadPostgresMigrations(POSTGRES_MIGRATIONS_DIR)];
      await runMigrations(ownerStore, { sources });
      if (!coreOnly && runtimeRole) {
        await grantRuntimeRole(
          (handler, input) => slot.call(handler, { ...input, connection: descriptor, role: input?.role ?? 'owner' }),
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
      if (!table.scoped) return independentDigest(ownerStore, table);
      const digest = new TableDigest();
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
        call: (handler, input) => slot.call(handler, { ...input, connection: descriptor }),
        connection: descriptor,
        role: 'runtime',
      });
    },
    async resetSequences() {},
    async close() {
      await ownerStore.close().catch(() => {});
    },
  };
}

const at = '2026-12-03T00:00:00.000Z';
await raw.transaction(async (tx) => {
  await tx.run(
    `INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
     VALUES ('id-1', 'a@example.invalid', 'a@example.invalid', 1, 'A', 'staff', 'active', 1, ?, ?)`,
    [at, at],
  );
  await tx.run(
    `INSERT INTO sessions (id, identity_id, token_hash, auth_epoch, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent)
     VALUES ('sess-1', 'id-1', 'tok', 1, ?, ?, ?, NULL, '127.0.0.1', 'c')`,
    [at, at, '2099-01-01T00:00:00.000Z'],
  );
  await tx.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES ('tenant-a', 'A', 'active', 'default', ?)`,
    [at],
  );
  await tx.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at)
     VALUES ('store-a', 'tenant-a', 'A', 'active', 'default', ?)`,
    [at],
  );
  const chunk = 500;
  for (let i = 0; i < auditRows; i += chunk) {
    const values = [];
    const params = [];
    for (let j = i; j < Math.min(auditRows, i + chunk); j += 1) {
      values.push("(?, ?, 'system', 'seed', 'seed.row', 'audit', NULL, NULL, 'success', '{}', NULL)");
      params.push(`audit-${String(j).padStart(6, '0')}`, at);
    }
    await tx.run(
      `INSERT INTO audit_log (id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id) VALUES ${values.join(',')}`,
      params,
    );
  }
});

let auditChunks = 0;
const cutover = createCutover({
  anchor,
  gate,
  keyring,
  openTarget,
  chunkRows,
  onPoint: async (name, info) => {
    send({ type: 'point', name, info: info ?? null });
    if (point === 'rollback_table_dropped') {
      if (name === 'verified') throw new Error('force rollback');
      if (name === 'rollback_table_dropped') await new Promise(() => {});
      return;
    }
    if (point === 'flipped_failure') {
      if (name === 'flipped') {
        send({ type: 'point', name: 'flipped_failure', info: null });
        // Exit hard so the in-process catch cannot roll forward; parent recovery must.
        process.exit(2);
      }
      return;
    }
    if (name !== point) return;
    if (point === 'copy_chunk') {
      if (info?.table !== 'audit_log') return;
      auditChunks += 1;
      if (auditChunks < 10) return;
    }
    await new Promise(() => {});
  },
});

send({ type: 'ready' });
try {
  if (point === 'foreign_table') {
    const prep = await openTarget(connection);
    await prep.ownerCall('query', {
      role: 'owner',
      sql: `CREATE TABLE foreign_keep (id TEXT PRIMARY KEY)`,
      params: [],
      mode: 'run',
    });
    await prep.close().catch(() => {});
    send({ type: 'point', name: 'foreign_table', info: null });
  }
  if (point === 'marker_read_error') {
    // Reach a postgres/active + pending marker state, then exit for parent recovery.
    const result = await cutover.run({ connection, plugin });
    send({ type: 'point', name: 'marker_read_error', info: { migration_id: result.migration_id } });
    // Force the marker back to pending so recovery has work to do, then exit.
    const live = await openTarget(connection);
    await live.ownerCall('query', {
      role: 'owner',
      sql: `UPDATE cutover_ledger SET state = 'pending' WHERE migration_id = ?`,
      params: [result.migration_id],
      mode: 'run',
    });
    await live.close().catch(() => {});
    send({ type: 'ready_for_recovery' });
    process.exit(0);
  }
  await cutover.run({ connection, plugin });
  send({ type: 'done' });
  process.exit(0);
} catch (error) {
  send({ type: 'error', message: String(error?.message ?? error), code: error?.code ?? null });
  if (point === 'rollback_table_dropped') await new Promise(() => {});
  if (point === 'flipped_failure' || point === 'foreign_table') {
    send({ type: 'ready_for_recovery' });
    process.exit(1);
  }
  process.exit(1);
}
