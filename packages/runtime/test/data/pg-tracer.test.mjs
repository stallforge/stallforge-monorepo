// Tracer: one insert, get and guarded adjust through the Postgres data backend on real PostgreSQL.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createProviderStore } from '../../src/database/provider.mjs';
import { normalizeScope, PLATFORM_SCOPE, TenancyError, toSlotScope } from '../../src/tenancy/scope.mjs';
import { openSlot, scratchDatabase } from '../database/pg-slot.mjs';
import { openPgBackend, pgDataAvailable, skipPg } from './pg-harness.mjs';

const payment = (n, extra = {}) => ({
  order_id: `o${n}`,
  event_id: `e${n}`,
  status: 'created',
  amount: '1000',
  attempts: 0,
  settled: false,
  ...extra,
});

test('null scope maps to the platform scope; a store without a tenant is refused', () => {
  assert.deepEqual(normalizeScope({ tenant: null, store: null }), PLATFORM_SCOPE);
  assert.deepEqual(toSlotScope({ tenant: null, store: null }), {
    tenant_id: 'platform',
    store_id: 'platform',
  });
  assert.throws(
    () => normalizeScope({ tenant: null, store: 's1' }),
    (error) => {
      assert.equal(error instanceof TenancyError, true);
      assert.equal(error.code, 'bad_scope');
      return true;
    },
  );
});

test('Postgres backend: insert and get are scoped; adjust with a guard', { skip: skipPg }, async (t) => {
  assert.equal(pgDataAvailable.ok, true);
  const h = await openPgBackend(t);
  const row = await h.backend.execute(h.A, 'shop', 'insert', { table: 'payments', row: payment(1) });
  assert.match(row.id, /^[0-9a-f-]{36}$/);
  assert.equal(row.version, 1);

  const got = await h.backend.execute(h.A, 'shop', 'get', { table: 'payments', id: row.id });
  assert.equal(got.event_id, 'e1');

  await assert.rejects(
    () => h.backend.execute(h.B, 'shop', 'get', { table: 'payments', id: row.id }),
    (error) => {
      assert.equal(error.code, 'not_found');
      return true;
    },
  );

  assert.equal(await h.backend.rowCount(h.A, 'shop', 'payments'), 1);
  assert.equal(await h.backend.rowCount(h.B, 'shop', 'payments'), 0);

  const adjusted = await h.backend.execute(h.A, 'shop', 'adjust', {
    table: 'payments',
    id: row.id,
    require: [{ field: 'attempts', op: 'eq', value: 0 }],
    add: { attempts: 1 },
  });
  assert.equal(adjusted.attempts, 1);
  assert.equal(adjusted.version, 2);

  await assert.rejects(
    () =>
      h.backend.execute(h.A, 'shop', 'adjust', {
        table: 'payments',
        id: row.id,
        require: [{ field: 'attempts', op: 'eq', value: 0 }],
        add: { attempts: 1 },
      }),
    (error) => {
      assert.equal(error.code, 'precondition_failed');
      return true;
    },
  );
  const after = await h.backend.execute(h.A, 'shop', 'get', { table: 'payments', id: row.id });
  assert.equal(after.attempts, 1);
  assert.equal(after.version, 2);

  const platform = await h.backend.execute(h.nullScope, 'shop', 'insert', {
    table: 'payments',
    row: payment(2),
  });
  assert.equal(await h.backend.rowCount(PLATFORM_SCOPE, 'shop', 'payments'), 1);
  assert.equal(platform.event_id, 'e2');
});

test('provider store.transaction sends scope with begin when given', { skip: skipPg }, async (t) => {
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const seen = [];
  const call = async (handler, input) => {
    if (handler === 'begin') seen.push(structuredClone(input));
    return slot.call(handler, input);
  };
  const store = await createProviderStore({
    call,
    connection: database.connection,
    role: 'owner',
  });
  t.after(async () => {
    await store.close().catch(() => {});
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await cleaner.call('query', {
        connection: {
          runtime_url: process.env.PG_TEST_URL,
          owner_url: process.env.PG_TEST_URL,
          pooled: false,
          tls_mode: 'plain-local',
        },
        role: 'owner',
        sql: `DROP DATABASE IF EXISTS "${database.name}" WITH (FORCE)`,
        params: [],
        mode: 'run',
      });
    } finally {
      await cleaner.close();
    }
  });

  await store.transaction(async () => 'ok');
  assert.equal(seen.at(-1)?.scope, undefined);

  await store.transaction(async () => 'ok', { scope: { tenant_id: 't1', store_id: 's1' } });
  assert.deepEqual(seen.at(-1)?.scope, { tenant_id: 't1', store_id: 's1' });
});
