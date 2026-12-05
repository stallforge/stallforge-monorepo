import assert from 'node:assert/strict';
import test from 'node:test';
import { TABLES } from '#contracts/src/data-api/conformance-cases.mjs';
import { createPostgresDataBackend } from '../../src/data/postgres-backend.mjs';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { applyTables, physicalTable } from '../../src/loader/tables.mjs';
import { openSlot, scratchDatabase, skipPg } from '../database/pg-slot.mjs';

test('applyTables on postgres records the declaration and creates no p_ table until backend.declare', {
  skip: skipPg,
}, async (t) => {
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const call = (handler, input) => slot.call(handler, input);
  const { store } = await prepareProviderStore({ call, connection: database.connection });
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

  assert.equal(store.kind, 'postgres');
  const first = await applyTables({ store, manifest: { name: 'shop', version: '1.0.0', tables: TABLES } });
  assert.ok(first.revision >= 0);
  const physical = physicalTable('shop', 'payments');
  const missing = await slot.call('query', {
    connection: database.connection,
    role: 'owner',
    sql: `SELECT to_regclass(?) AS name`,
    params: [physical],
    mode: 'one',
  });
  assert.equal(missing.rows[0]?.name, null);

  const bound = (handler, input) => slot.call(handler, { ...input, connection: database.connection, role: 'runtime' });
  const ownerCall = (handler, input) =>
    slot.call(handler, { ...input, connection: database.connection, role: 'owner' });
  const backend = createPostgresDataBackend({ call: bound, ownerCall });
  await backend.declare('shop', TABLES);
  const after = await slot.call('query', {
    connection: database.connection,
    role: 'owner',
    sql: `SELECT to_regclass(?) AS name`,
    params: [physical],
    mode: 'one',
  });
  assert.ok(after.rows[0]?.name);

  const second = await applyTables({ store, manifest: { name: 'shop', version: '1.0.0', tables: TABLES } });
  assert.equal(second.steps, 0);
  await backend.declare('shop', TABLES);
});
