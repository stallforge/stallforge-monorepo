import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { dropDatabase, openSlot, pgAvailable, scratchDatabase, skipPg } from '../database/pg-slot.mjs';

export { pgAvailable, skipPg };

export async function openSqliteStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idem-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
}

export async function openPostgresStore(t) {
  if (!pgAvailable.ok) throw new Error(pgAvailable.reason);
  const slot = await openSlot();
  const database = await scratchDatabase(slot);
  const { store } = await prepareProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection: database.connection,
  });
  await slot.call('query', {
    connection: database.connection,
    role: 'owner',
    sql: 'SELECT apply_scope_policies()',
    params: [],
    mode: 'run',
  });
  t.after(async () => {
    await store.close().catch(() => {});
    await slot.close().catch(() => {});
    const cleaner = await openSlot();
    try {
      await dropDatabase(cleaner, database.name);
    } finally {
      await cleaner.close();
    }
  });
  return store;
}

export async function openStores(t) {
  const stores = [{ name: 'sqlite', store: await openSqliteStore(t) }];
  if (!skipPg) stores.push({ name: 'postgres', store: await openPostgresStore(t) });
  return stores;
}
