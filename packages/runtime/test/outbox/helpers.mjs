import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareProviderStore } from '../../src/database/prepare.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { createOutbox } from '../../src/outbox/outbox.mjs';
import { createRelay } from '../../src/outbox/relay.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { PLATFORM_SCOPE } from '../../src/tenancy/scope.mjs';
import { dropDatabase, openSlot, pgAvailable, scratchDatabase, skipPg } from '../database/pg-slot.mjs';

export { pgAvailable, skipPg };

export async function openSqliteStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'outbox-'));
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

/** Returns migrated stores: always SQLite; PostgreSQL when env is set. */
export async function openStores(t) {
  const sqlite = await openSqliteStore(t);
  const postgres = skipPg ? null : await openPostgresStore(t);
  return {
    sqlite,
    postgres,
    scopes: [PLATFORM_SCOPE, { tenant: 'tenant-a', store: 'store-a' }],
  };
}

export function makeOutbox(store, clock = () => new Date()) {
  return createOutbox({ store, clock });
}

export function makeRelay({ store, outbox, events, runnerId = 'runner-1', clock, scopes }) {
  return createRelay({
    store,
    outbox,
    events,
    runnerId,
    log: silentLogger,
    clock,
    ...(scopes ? { scopes } : {}),
  });
}
