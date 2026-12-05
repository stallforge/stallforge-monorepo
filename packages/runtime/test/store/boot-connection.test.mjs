import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { VaultError } from '../../src/secrets/keyring.mjs';
import {
  dropCandidate,
  openConnection,
  promoteCandidate,
  putCandidate,
  readConnection,
  replaceActive,
  sealConnection,
} from '../../src/store/boot-connection.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { testKeyring } from '../cutover/helpers.mjs';

test('boot connection seals, opens, promotes and drops without leaking the password', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-conn-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  const keyring = testKeyring();
  const password = 'super-secret-password-9f3a';
  const descriptor = {
    runtime_url: `postgres://rt:${password}@127.0.0.1:55432/db`,
    owner_url: `postgres://owner:${password}@127.0.0.1:55432/db`,
    pooled: false,
    tls_mode: 'plain-local',
    local: true,
  };

  const sealed = sealConnection({ keyring, descriptor });
  assert.equal(sealed.includes(password), false);
  assert.equal(sealed.includes('127.0.0.1'), false);
  const opened = openConnection({ keyring, sealed });
  assert.deepEqual(opened, descriptor);

  const wrong = testKeyring();
  assert.throws(
    () => openConnection({ keyring: wrong, sealed }),
    (error) => error instanceof VaultError,
  );

  await store.transaction(async (tx) => {
    await putCandidate(tx, { plugin: 'database-postgres', sealed, migrationId: 'm1' });
    await promoteCandidate(tx, { migrationId: 'm1' });
  });
  const active = await readConnection(store, 'active');
  assert.equal(active.plugin, 'database-postgres');
  assert.equal(active.migrationId, 'm1');
  assert.equal(await readConnection(store, 'candidate'), null);
  assert.deepEqual(openConnection({ keyring, sealed: active.sealed }), descriptor);

  await store.transaction(async (tx) => {
    await putCandidate(tx, { plugin: 'database-postgres', sealed, migrationId: 'm2' });
    await dropCandidate(tx, { migrationId: 'm2' });
    await replaceActive(tx, { plugin: 'database-postgres', sealed });
  });
  assert.equal(await readConnection(store, 'candidate'), null);
  const replaced = await readConnection(store, 'active');
  assert.equal(replaced.migrationId, null);

  const fileText = fs.readFileSync(store.path, 'utf8');
  assert.equal(fileText.includes(password), false);

  await store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
