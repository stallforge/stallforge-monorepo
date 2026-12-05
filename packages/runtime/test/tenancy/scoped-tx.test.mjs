import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { runScoped } from '../../src/tenancy/scope.mjs';
import { openSlot, scratchDatabase, skipPg } from '../database/pg-slot.mjs';

test('runScoped on sqlite just runs the function', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scoped-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const value = await runScoped(store, { tenant: 't1', store: 's1' }, async (tx) => {
    await tx.exec('SELECT 1');
    return 7;
  });
  assert.equal(value, 7);
});

test('runScoped on postgres sets transaction-local scope settings', { skip: skipPg }, async (t) => {
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const { store } = await prepareProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection: database.connection,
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

  const inside = await runScoped(store, { tenant: 'tenant-a', store: 'store-a' }, async (tx) => {
    const tenant = await tx.get(`SELECT current_setting('app.tenant', true) AS v`);
    const shop = await tx.get(`SELECT current_setting('app.store', true) AS v`);
    return { tenant: tenant.v, store: shop.v };
  });
  assert.deepEqual(inside, { tenant: 'tenant-a', store: 'store-a' });

  const after = await store.transaction(async (tx) => {
    const tenant = await tx.get(`SELECT current_setting('app.tenant', true) AS v`);
    const shop = await tx.get(`SELECT current_setting('app.store', true) AS v`);
    return { tenant: tenant.v, store: shop.v };
  });
  assert.equal(after.tenant === null || after.tenant === '', true);
  assert.equal(after.store === null || after.store === '', true);
});
