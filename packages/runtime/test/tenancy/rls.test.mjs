import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import kitchenSink from '#contracts/fixtures/plugins/kitchen-sink/plugin.json' with { type: 'json' };
import { createPostgresDataBackend } from '../../src/data/postgres-backend.mjs';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { grantRuntimeRole } from '../../src/tenancy/grants.mjs';
import { openSlot, scratchDatabase, skipPg } from '../database/pg-slot.mjs';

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

test('postgres migrations apply scope policies and grant the runtime role', { skip: skipPg }, async (t) => {
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const adminUrl = process.env.PG_TEST_URL;
  const admin = {
    runtime_url: adminUrl,
    owner_url: adminUrl,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };
  const role = `rt_${randomBytes(6).toString('hex')}`;
  const password = randomBytes(18).toString('base64url');
  await slot.call('query', {
    connection: admin,
    role: 'owner',
    sql: `CREATE ROLE "${role}" LOGIN PASSWORD '${password.replace(/'/g, "''")}'`,
    params: [],
    mode: 'run',
  });
  await slot.call('query', {
    connection: admin,
    role: 'owner',
    sql: `GRANT CONNECT ON DATABASE "${database.name}" TO "${role}"`,
    params: [],
    mode: 'run',
  });

  const ownerUrl = withDatabase(adminUrl, database.name);
  const runtimeUrl = withUser(ownerUrl, role, password);
  const connection = {
    runtime_url: runtimeUrl,
    owner_url: ownerUrl,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };

  const { store, applied } = await prepareProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection,
  });
  assert.ok(applied.some((step) => step.namespace === 'postgres' && step.id === '0070'));
  const again = await prepareProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection,
  });
  assert.equal(again.applied.length, 0);
  await again.store.close();

  const ownerCall = (handler, input) => slot.call(handler, { ...input, connection, role: 'owner' });
  const zero = await ownerCall('query', {
    sql: 'SELECT apply_scope_policies() AS n',
    params: [],
    mode: 'one',
  });
  assert.equal(Number(zero.rows[0].n), 0);

  await ownerCall('query', {
    sql: `CREATE TABLE scratch_scoped (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        store_id TEXT NOT NULL,
        n INTEGER NOT NULL
      )`,
    params: [],
    mode: 'run',
  });
  const one = await ownerCall('query', {
    sql: 'SELECT apply_scope_policies() AS n',
    params: [],
    mode: 'one',
  });
  assert.equal(Number(one.rows[0].n), 1);

  const catalog = await ownerCall('query', {
    sql: `SELECT c.relname AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = current_schema() AND c.relkind = 'r'
              AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema = n.nspname AND x.table_name = c.relname AND x.column_name = 'tenant_id' AND x.is_nullable = 'NO')
              AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema = n.nspname AND x.table_name = c.relname AND x.column_name = 'store_id' AND x.is_nullable = 'NO')`,
    params: [],
    mode: 'all',
  });
  assert.ok(catalog.rows.length >= 1);
  for (const row of catalog.rows) {
    assert.equal(row.enabled, true, row.name);
    assert.equal(row.forced, true, row.name);
  }

  const granted = await grantRuntimeRole(ownerCall, role);
  assert.ok(granted >= 1);

  const facts = await ownerCall('query', {
    sql: `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = ?`,
    params: [role],
    mode: 'one',
  });
  assert.equal(facts.rows[0].rolsuper, false);
  assert.equal(facts.rows[0].rolbypassrls, false);

  const owns = await ownerCall('query', {
    sql: `SELECT COUNT(*) AS n FROM pg_tables WHERE tableowner = ?`,
    params: [role],
    mode: 'one',
  });
  assert.equal(Number(owns.rows[0].n), 0);

  await assert.rejects(
    () =>
      slot.call('query', {
        connection,
        role: 'runtime',
        sql: 'CREATE TABLE should_fail (id TEXT)',
        params: [],
        mode: 'run',
      }),
    () => true,
  );

  const ledger = await slot
    .call('query', {
      connection,
      role: 'runtime',
      sql: 'SELECT COUNT(*) AS n FROM schema_migrations',
      params: [],
      mode: 'one',
    })
    .catch((error) => error);
  assert.ok(ledger instanceof Error || Number(ledger.rows?.[0]?.n) === 0 || ledger.code);

  const call = (handler, input) => slot.call(handler, { ...input, connection, role: 'runtime' });
  const backend = createPostgresDataBackend({ call, ownerCall });
  await backend.declare('shop', kitchenSink.tables);
  const A = { tenant: 'tenant-a', store: 'store-a' };
  const B = { tenant: 'tenant-b', store: 'store-b' };
  const payment = {
    order_id: 'o1',
    event_id: 'e1',
    status: 'created',
    amount: '10',
    attempts: 0,
    settled: false,
  };
  await backend.execute(A, 'shop', 'insert', { table: 'payments', row: payment });
  await backend.execute(B, 'shop', 'insert', {
    table: 'payments',
    row: { ...payment, order_id: 'o2', event_id: 'e2' },
  });

  const physical = 'p_shop__payments';
  const scoped = await slot.call('begin', {
    connection,
    role: 'runtime',
    scope: { tenant_id: 'tenant-a', store_id: 'store-a' },
  });
  const onlyA = await slot.call('tx_query', {
    tx: scoped.tx,
    sql: `SELECT event_id FROM "${physical}"`,
    params: [],
    mode: 'all',
  });
  await slot.call('commit', { tx: scoped.tx });
  assert.deepEqual(
    onlyA.rows.map((r) => r.event_id),
    ['e1'],
  );

  const bare = await slot.call('begin', { connection, role: 'runtime' });
  const none = await slot.call('tx_query', {
    tx: bare.tx,
    sql: `SELECT event_id FROM "${physical}"`,
    params: [],
    mode: 'all',
  });
  await slot.call('commit', { tx: bare.tx });
  assert.equal(none.rows.length, 0);

  t.after(async () => {
    await store.close().catch(() => {});
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await cleaner.call('query', {
        connection: admin,
        role: 'owner',
        sql: `DROP DATABASE IF EXISTS "${database.name}" WITH (FORCE)`,
        params: [],
        mode: 'run',
      });
      await cleaner.call('query', {
        connection: admin,
        role: 'owner',
        sql: `DROP ROLE IF EXISTS "${role}"`,
        params: [],
        mode: 'run',
      });
    } finally {
      await cleaner.close();
    }
  });
});
