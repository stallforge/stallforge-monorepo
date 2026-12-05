import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSystemStore } from '../../src/store/sqlite-store.mjs';
import { runStoreContract } from './contract.mjs';
import { newProviderStore, skipPg } from './pg-slot.mjs';

runStoreContract('sqlite', async (t, { onHookError }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-'));
  const store = await openSystemStore({ filePath: path.join(dir, 'system.db'), onHookError });
  t.after(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return store;
});

runStoreContract('postgres', async (t, { onHookError }) => (await newProviderStore(t, { onHookError })).store, {
  skip: skipPg,
});
