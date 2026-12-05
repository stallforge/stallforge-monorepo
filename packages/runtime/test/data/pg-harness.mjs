// Shared PostgreSQL data-backend harness: template clone, shared runtime role, kitchen-sink declare.
import kitchenSink from '#contracts/fixtures/plugins/kitchen-sink/plugin.json' with { type: 'json' };
import { createPostgresDataBackend } from '../../src/data/postgres-backend.mjs';
import { dropDatabase, openSlot, pgAvailable, scratchDatabase } from '../database/pg-slot.mjs';
import { sharedRuntimeRole, templateFor } from '../support/pg-template.mjs';

export { pooledAvailable, skipPooled } from '../database/pg-slot.mjs';

const PLUGIN = 'shop';
const adminUrl = () => process.env.PG_TEST_URL ?? '';
const runtimeUrlEnv = () => process.env.PG_TEST_RUNTIME_URL ?? '';

export const pgDataAvailable = (() => {
  if (!pgAvailable.ok) return { ok: false, reason: pgAvailable.reason };
  return { ok: true, reason: '' };
})();
export const skipPg = pgDataAvailable.ok ? false : `not run: ${pgDataAvailable.reason}`;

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

/**
 * Opens a Postgres data backend on a scratch database. Closes and drops the clone when the test ends.
 * @param {import('node:test').TestContext} t
 * @param {{ rowLevelSecurity?: boolean, template?: 'declared' | 'none' | { key: string, build: (name: string) => Promise<void> } }} [options]
 */
export async function openPgBackend(t, { rowLevelSecurity = true, template = 'declared' } = {}) {
  if (!pgDataAvailable.ok) throw new Error(pgDataAvailable.reason);

  const slot = await openSlot();
  const admin = {
    runtime_url: adminUrl(),
    owner_url: adminUrl(),
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  const adminSql = (sql, params = []) =>
    slot.call('query', { connection: admin, role: 'owner', sql, params, mode: 'run' });

  const useTemplate = template !== 'none';
  const templateInfo = useTemplate ? await templateFor(rowLevelSecurity, template) : null;
  const database = templateInfo
    ? await scratchDatabase(slot, { template: templateInfo.name })
    : await scratchDatabase(slot);

  const role = await sharedRuntimeRole();
  let runtimeRole = role?.name ?? null;
  const runtimePassword = role?.password ?? null;
  let runtimeUrl = runtimeUrlEnv();

  if (runtimeUrl === '') {
    if (!role) {
      runtimeUrl = withDatabase(runtimeUrlEnv(), database.name);
    } else {
      // Process-owned shared role; not dropped per test.
      await adminSql(`GRANT CONNECT ON DATABASE "${database.name}" TO "${runtimeRole}"`).catch(() => undefined);
      runtimeUrl = withUser(withDatabase(adminUrl(), database.name), runtimeRole, runtimePassword);
    }
  } else {
    runtimeUrl = withDatabase(runtimeUrl, database.name);
    runtimeRole = null;
  }

  const ownerUrl = withDatabase(adminUrl(), database.name);
  const connection = {
    runtime_url: runtimeUrl,
    owner_url: ownerUrl,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };

  // On a clone the tables already exist; skip migrate while declare fills the in-memory registry.
  let suppressMigrate = Boolean(templateInfo);
  const call = (handler, input) => slot.call(handler, { role: 'runtime', ...input, connection });
  const ownerCall = (handler, input) => {
    if (suppressMigrate && handler === 'migrate') return Promise.resolve({});
    const r = handler === 'query' || handler === 'begin' || handler === 'migrate' ? 'owner' : 'runtime';
    return slot.call(handler, { ...input, connection, role: r });
  };

  await adminSql(`GRANT USAGE ON SCHEMA public TO "${runtimeRole ?? 'PUBLIC'}"`).catch(() => undefined);

  const backend = createPostgresDataBackend({ call, ownerCall, rowLevelSecurity });
  if (useTemplate) {
    await backend.declare(PLUGIN, kitchenSink.tables);
    suppressMigrate = false;
  }
  // template === 'none': leave unmigrated; callers that need tables declare themselves.

  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await backend.close().catch(() => {});
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await dropDatabase(cleaner, database.name);
    } finally {
      await cleaner.close();
    }
  };
  t.after(cleanup);

  return {
    backend,
    A: { tenant: 'tenant-a', store: 'store-a' },
    B: { tenant: 'tenant-b', store: 'store-b' },
    nullScope: { tenant: null, store: null },
    prepare: async (plugin, tables) => backend.declare(plugin, tables),
    plugin: PLUGIN,
    tables: kitchenSink.tables,
    call,
    ownerCall,
    connection,
    runtimeRole,
    databaseName: database.name,
    adminCall: (handler, input) => slot.call(handler, { ...input, connection: admin, role: 'owner' }),
    cleanup,
  };
}
