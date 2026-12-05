// @ts-nocheck
// Shared cutover test helpers: seeded SQLite system store and a scratch PostgreSQL target.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TableDigest } from '../../src/cutover/checksum.mjs';
import { createProviderStore } from '../../src/database/provider.mjs';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { Keyring } from '../../src/secrets/keyring.mjs';
import { createVault } from '../../src/secrets/vault.mjs';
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
import { dropDatabase, openSlot, pgAvailable, scratchDatabase, skipPg } from '../database/pg-slot.mjs';
import { sharedRuntimeRole } from '../support/pg-template.mjs';
import { waitFor } from '../support/wait.mjs';

export { pgAvailable, skipPg };

/** @type {WeakMap<object, Array<() => void | Promise<void>>>} */
const testCleanups = new WeakMap();

/**
 * node:test runs `t.after` hooks in registration order (FIFO). Push cleanups here so
 * they run LIFO: worker/pool stops registered later run before earlier DROP DATABASE.
 * @param {import('node:test').TestContext} t
 * @param {() => void | Promise<void>} fn
 */
export function registerTestCleanup(t, fn) {
  let stack = testCleanups.get(t);
  if (!stack) {
    stack = [];
    testCleanups.set(t, stack);
    t.after(async () => {
      const list = testCleanups.get(t) ?? [];
      testCleanups.delete(t);
      for (const cleanup of [...list].reverse()) {
        try {
          await cleanup();
        } catch {
          /* best-effort — a failed stop must not skip DROP */
        }
      }
    });
  }
  stack.push(fn);
}

const PLUGIN = 'database-postgres';
const adminUrl = () => process.env.PG_TEST_URL ?? '';

const withUser = (url, user, password) => {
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

const entry = (id) => ({ id, key: randomBytes(32) });

export function testKeyring() {
  return new Keyring(entry('kcut'));
}

export function testGate(options = {}) {
  return createWriteGate({ drainMs: options.drainMs ?? 2_000, ...options });
}

/** Order-independent digest of a table from any reader that speaks get/all. */
export async function independentDigest(reader, table) {
  const digest = new TableDigest();
  const order = table.pks.map((p) => `"${p}"`).join(', ');
  let after = null;
  for (;;) {
    let rows;
    if (after === null) {
      rows = await reader.all(`SELECT * FROM "${table.name}" ORDER BY ${order} LIMIT 500`);
    } else {
      const preds = table.pks.map((p) => `"${p}"`).join(', ');
      const marks = table.pks.map(() => '?').join(', ');
      rows = await reader.all(
        `SELECT * FROM "${table.name}" WHERE (${preds}) > (${marks}) ORDER BY ${order} LIMIT 500`,
        after,
      );
    }
    if (rows.length === 0) break;
    for (const row of rows) {
      const mapped = {};
      for (const col of table.columns) {
        let value = row[col.name];
        if (col.type === 'integer' && value !== null && value !== undefined) value = Number(value);
        mapped[col.name] = value === undefined ? null : value;
      }
      digest.add(table.columns, mapped);
    }
    after = table.pks.map((p) => rows[rows.length - 1][p]);
    if (rows.length < 500) break;
  }
  return digest;
}

/**
 * Migrates a fresh SQLite system store and fills every core table with plausible rows.
 * @param {string} dir data directory
 * @param {{ audit?: number, keyring?: import('../../src/secrets/keyring.mjs').Keyring }} [options]
 */
export async function seedSystemStore(dir, { audit = 2_000, keyring = testKeyring() } = {}) {
  const { store: raw, bootRecord } = await prepareSystemStore({ dataDir: dir });
  const anchor = createAnchorStore(raw);
  const at = '2026-12-03T00:00:00.000Z';
  const vault = createVault({ keyring });

  await raw.transaction(async (tx) => {
    await vault.put(tx, { owner: 'core', name: 'smtp', plaintext: 'smtp-secret-value' });
    await tx.run(
      `INSERT INTO settings (id, scope_key, tenant_id, store_id, owner, setting_key, value_json, version, updated_at, updated_by)
       VALUES (?, ?, NULL, NULL, ?, ?, ?, 1, ?, NULL)`,
      ['set-1', 'platform', 'core', 'locale', '"en"', at],
    );
    for (let i = 0; i < audit; i += 1) {
      await tx.run(
        `INSERT INTO audit_log (id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id)
         VALUES (?, ?, 'system', 'seed', 'seed.row', 'audit', NULL, NULL, 'success', '{}', NULL)`,
        [`audit-${String(i).padStart(5, '0')}`, at],
      );
    }
    await tx.run(
      `INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
       VALUES ('id-1', 'admin@example.invalid', 'admin@example.invalid', 1, 'Admin', 'staff', 'active', 1, ?, ?)`,
      [at, at],
    );
    await tx.run(
      `INSERT INTO credentials (id, identity_id, kind, hash, algorithm, failed_count, lock_level, locked_until, created_at, updated_at)
       VALUES ('cred-1', 'id-1', 'password', 'hash', 'argon2id', 0, 0, NULL, ?, ?)`,
      [at, at],
    );
    await tx.run(
      `INSERT INTO sessions (id, identity_id, token_hash, auth_epoch, created_at, last_seen_at, expires_at, revoked_at, ip, user_agent)
       VALUES ('sess-1', 'id-1', 'tokhash', 1, ?, ?, ?, NULL, '127.0.0.1', 'test')`,
      [at, at, '2027-01-01T00:00:00.000Z'],
    );
    await tx.run(
      `INSERT INTO auth_tokens (id, identity_id, purpose, token_hash, created_at, expires_at, used_at)
       VALUES ('atok-1', 'id-1', 'email_verify', 'invhash', ?, ?, NULL)`,
      [at, '2027-01-01T00:00:00.000Z'],
    );
    await tx.run(
      `INSERT INTO outbox_messages (id, kind, recipient, payload_json, status, attempts, created_at, expires_at, sent_at)
       VALUES ('om-1', 'email', 'admin@example.invalid', '{}', 'pending', 0, ?, ?, NULL)`,
      [at, '2027-01-01T00:00:00.000Z'],
    );
    await tx.run(
      `INSERT INTO actors (id, actor_type, display_name, status, created_at, updated_at)
       VALUES ('act-1', 'staff', 'Admin', 'active', ?, ?)`,
      [at, at],
    );
    await tx.run(
      `INSERT INTO roles (id, name, description, is_system, created_at, updated_at)
       VALUES ('role-1', 'admin', 'Administrator', 1, ?, ?)`,
      [at, at],
    );
    await tx.run(`INSERT INTO role_policies (role_id, policy) VALUES ('role-1', 'system.admin')`);
    await tx.run(
      `INSERT INTO policy_registry (policy, resource, operation, owner, registered_at)
       VALUES ('system.admin', 'system', 'admin', 'core', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO assignments (id, actor_id, role_id, scope_key, tenant_id, store_id, created_at, created_by)
       VALUES ('asg-1', 'act-1', 'role-1', 'platform', NULL, NULL, ?, NULL)`,
      [at],
    );
    await tx.run(
      `INSERT INTO api_keys (id, name, key_prefix, secret_hash, tenant_id, store_id, expires_at, revoked_at, last_used_at, created_at, created_by)
       VALUES ('act-1', 'seed', 'sk_', 'hash', NULL, NULL, NULL, NULL, NULL, ?, NULL)`,
      [at],
    );
    await tx.run(`INSERT INTO rbac_state (id, permissions_generation) VALUES ('1', 1)`);
    await tx.run(
      `INSERT INTO plugin_registry (name, version, plugin_type, trust, source, dir, required, state, reason_code, reason, bundle_sha256, manifest_sha256, capabilities_hash, updated_at)
       VALUES ('demo', '0.1.0', 'community', 'signed', 'local', '/tmp/demo', 0, 'installed', NULL, NULL, NULL, NULL, 'abc', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO plugin_approvals (id, plugin, version, capabilities_hash, capabilities, approved_by, approved_at, suite_passed)
       VALUES ('pa-1', 'demo', '0.1.0', 'abc', '[]', 'seed', ?, 1)`,
      [at],
    );
    await tx.run(
      `INSERT INTO plugin_declarations (plugin, revision, declaration, checksum, updated_at)
       VALUES ('demo', 1, '{}', 'chk', ?)`,
      [at],
    );
    await tx.run(`INSERT INTO setup_token (id, token_hash, created_at) VALUES ('1', 'setuphash', ?)`, [at]);
    await tx.run(`INSERT INTO instance_stage (id, stage, updated_at) VALUES ('1', 'system', ?)`, [at]);
    await tx.run(
      `INSERT INTO tenants (id, name, status, default_marker, created_at)
       VALUES ('tenant-a', 'Tenant A', 'active', 'default', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at)
       VALUES ('store-a', 'tenant-a', 'Store A', 'active', 'default', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO event_outbox (id, tenant_id, store_id, entity_type, entity_id, entity_version, name, source, payload_json, status, attempts, available_at, claimed_by, claimed_until, last_error, created_at, done_at)
       VALUES ('eo-1', 'tenant-a', 'store-a', 'order', 'o1', 1, 'order.created', 'core', '{}', 'pending', 0, ?, NULL, NULL, NULL, ?, NULL)`,
      [at, at],
    );
    await tx.run(
      `INSERT INTO processed_events (tenant_id, store_id, subscriber, event_id, processed_at)
       VALUES ('tenant-a', 'store-a', 'relay', 'eo-1', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO job_queue (id, tenant_id, store_id, queue, payload_json, dedupe_key, attempts, available_at, reserved_until, created_at)
       VALUES ('jq-1', 'tenant-a', 'store-a', 'default', '{}', 'd1', 0, ?, NULL, ?)`,
      [at, at],
    );
    await tx.run(
      `INSERT INTO lock_leases (tenant_id, store_id, name, owner, token, expires_at) VALUES ('platform', 'platform', 'lock-1', 'seed', 'tok', ?)`,
      ['2027-01-01T00:00:00.000Z'],
    );
    await tx.run(
      `INSERT INTO cache_invalidations (id, cache_key, kind, origin, created_at)
       VALUES ('ci-1', 'k1', 'key', 'seed', ?)`,
      [at],
    );
    await tx.run(`INSERT INTO job_ticks (job_key, tick, ran_at, runner) VALUES ('job-1', 't1', ?, 'seed')`, [at]);
    await tx.run(
      `INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, claim_id, result_json, started_at, completed_at, expires_at)
       VALUES ('tenant-a', 'store-a', 'c1', '/x', 'k1', 'rh', 'completed', 'cl1', '{}', ?, ?, NULL)`,
      [at, at],
    );
    await tx.run(
      `INSERT INTO inbound_events (tenant_id, store_id, source, event_id, received_at)
       VALUES ('tenant-a', 'store-a', 'hook', 'ev1', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO number_series (id, tenant_id, store_id, name, prefix, include_year, pad_width, start_value, next_value, scope_level, created_at)
       VALUES ('ns-1', 'tenant-a', 'store-a', 'orders', 'ORD', 0, 4, 1, 2, 'store', ?)`,
      [at],
    );
    await tx.run(
      `INSERT INTO number_issued (id, tenant_id, store_id, series_id, seq, formatted, document_type, document_id, issued_at, voided_at, void_reason)
       VALUES ('ni-1', 'tenant-a', 'store-a', 'ns-1', 1, 'ORD0001', 'order', 'o1', ?, NULL, NULL)`,
      [at],
    );
  });

  return { anchor, raw, bootRecord, keyring, dir };
}

function encodeCell(col, value) {
  if (value === null || value === undefined) return null;
  if (col.type === 'integer') return String(value);
  return value;
}

/**
 * Opens a scratch PostgreSQL database and returns an openTarget factory for the cutover engine.
 * @param {import('node:test').TestContext} t
 */
export async function freshTarget(t, { name, keep = false } = {}) {
  if (!pgAvailable.ok) throw new Error(pgAvailable.reason);

  const slot = await openSlot();
  // Cutover exercises migration itself: always start from an empty, unmigrated database.
  // Optional fixed `name` is for conformance snapshot templates and slot databases.
  // `keep: true` skips the drop cleanup so a template database can outlive the first case.
  if (name) {
    const cleaner = await openSlot();
    try {
      await dropDatabase(cleaner, name);
    } finally {
      await cleaner.close().catch(() => {});
    }
  }
  const database = await scratchDatabase(slot, name ? { name } : {});
  const admin = {
    runtime_url: adminUrl(),
    owner_url: adminUrl(),
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  const adminSql = (sql) => slot.call('query', { connection: admin, role: 'owner', sql, params: [], mode: 'run' });

  const shared = await sharedRuntimeRole();
  let runtimeRole;
  let runtimePassword;
  let runtimeUrl;
  if (shared) {
    runtimeRole = shared.name;
    runtimePassword = shared.password;
    await adminSql(`GRANT CONNECT ON DATABASE "${database.name}" TO "${runtimeRole}"`);
    await adminSql(`GRANT USAGE, CREATE ON SCHEMA public TO "${runtimeRole}"`).catch(() => undefined);
    runtimeUrl = withUser(withDatabase(adminUrl(), database.name), shared.name, shared.password);
  } else {
    runtimeRole = null;
    runtimePassword = null;
    runtimeUrl = withDatabase(process.env.PG_TEST_RUNTIME_URL, database.name);
  }

  const ownerUrl = withDatabase(adminUrl(), database.name);
  const connection = {
    runtime_url: runtimeUrl,
    owner_url: ownerUrl,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };

  const ownerCall = (handler, input) => {
    const role =
      handler === 'query' ||
      handler === 'begin' ||
      handler === 'migrate' ||
      handler === 'tx_query' ||
      handler === 'commit' ||
      handler === 'rollback'
        ? (input?.role ?? 'owner')
        : 'runtime';
    return slot.call(handler, { ...input, connection, role: input?.role ?? role });
  };

  // Reset public schema so each openTarget starts empty aside from privileges.
  await ownerCall('query', {
    role: 'owner',
    sql: 'DROP SCHEMA public CASCADE; CREATE SCHEMA public; GRANT ALL ON SCHEMA public TO PUBLIC',
    params: [],
    mode: 'run',
  });

  const cleanup = async () => {
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      // Poll the plain drop briefly; fall back to forced drop via dropDatabase.
      try {
        await waitFor(
          async () => {
            const soft = await cleaner
              .call('query', {
                connection: admin,
                role: 'owner',
                sql: `DROP DATABASE IF EXISTS "${database.name}"`,
                params: [],
                mode: 'run',
              })
              .then(() => true)
              .catch(() => false);
            return soft;
          },
          { timeout: 2000, interval: 10, description: `plain drop ${database.name}` },
        );
      } catch {
        await dropDatabase(cleaner, database.name);
      }
      // Shared process role is dropped at process end, not per test.
    } finally {
      await cleaner.close().catch(() => {});
    }
  };
  if (keep) {
    // Close the bootstrap slot handle so the database can be used as a TEMPLATE; do not drop it.
    registerTestCleanup(t, async () => {
      await slot.close().catch(() => {});
    });
  } else {
    registerTestCleanup(t, cleanup);
  }

  async function openTarget(descriptor = connection, _plugin = PLUGIN) {
    const bound = descriptor ?? connection;
    const ownerStore = await createProviderStore({
      call: (handler, input) => slot.call(handler, { ...input, connection: bound }),
      connection: bound,
      role: 'owner',
    });

    const insertVia = async (table, rows, handle) => {
      if (rows.length === 0) return;
      const cols = table.columns.map((c) => c.name);
      const placeholders = cols.map(() => '?').join(', ');
      const sql = `INSERT INTO "${table.name}" (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders})`;
      for (const row of rows) {
        const params = table.columns.map((col) => encodeCell(col, row[col.name]));
        await handle.run(sql, params);
      }
    };

    return {
      ownerCall: (handler, input) => slot.call(handler, { ...input, connection: bound, role: input?.role ?? 'owner' }),
      runtimeRole,
      ownerStore,
      password: runtimePassword,
      async migrate({ coreOnly = false } = {}) {
        const sources = coreOnly
          ? [loadCoreMigrations(CORE_MIGRATIONS_DIR)]
          : [loadCoreMigrations(CORE_MIGRATIONS_DIR), loadPostgresMigrations(POSTGRES_MIGRATIONS_DIR)];
        await runMigrations(ownerStore, { sources });
        if (!coreOnly) {
          await grantRuntimeRole(
            (handler, input) => slot.call(handler, { ...input, connection: bound, role: input?.role ?? 'owner' }),
            runtimeRole,
          );
        }
      },
      async insertRows(table, rows, options = {}) {
        if (options.tx) {
          await insertVia(table, rows, options.tx);
          return;
        }
        if (options.scope) {
          await runScoped(ownerStore, options.scope, async (tx) => insertVia(table, rows, tx));
          return;
        }
        if (table.scoped && rows.length > 0) {
          const groups = new Map();
          for (const row of rows) {
            const key = `${row.tenant_id}\0${row.store_id ?? TENANT_WIDE_STORE}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(row);
          }
          for (const group of groups.values()) {
            const storeId = group[0].store_id ?? TENANT_WIDE_STORE;
            const scope = {
              tenant: group[0].tenant_id,
              store: storeId === TENANT_WIDE_STORE ? null : storeId,
            };
            await runScoped(ownerStore, scope, async (tx) => insertVia(table, group, tx));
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
          const scope = { tenant: pair.tenant, store: storeId === TENANT_WIDE_STORE ? null : storeId };
          await runScoped(ownerStore, scope, async (tx) => {
            // Exact store_id filter: RLS also shows tenant-wide ('-') rows in every store scope.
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
          });
        }
        return digest;
      },
      async openRuntimeStore() {
        return createProviderStore({
          call: (handler, input) => slot.call(handler, { ...input, connection: bound }),
          connection: bound,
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
  }

  return {
    connection,
    openTarget,
    plugin: PLUGIN,
    runtimeRole,
    runtimePassword,
    cleanup,
    releaseHandle: async () => {
      await slot.close().catch(() => {});
    },
  };
}

export async function openSeededCutover(t, { audit = 2_000 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-'));
  const keyring = testKeyring();
  const seeded = await seedSystemStore(dir, { audit, keyring });
  const gate = testGate();
  t.after(async () => {
    await seeded.raw.close().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { ...seeded, gate, dir };
}
