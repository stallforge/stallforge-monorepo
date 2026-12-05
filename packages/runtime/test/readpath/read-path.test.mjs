// SELECT-only checks against a postgres-active data folder prepared for schema compatibility.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { envName, loadConfig } from '../../src/config/index.mjs';
import { createProviderStore } from '../../src/database/provider.mjs';
import { resolveKeyring } from '../../src/secrets/keyring.mjs';
import { openConnection, readConnection } from '../../src/store/boot-connection.mjs';
import { openSystemStore, readBootRecord } from '../../src/store/index.mjs';
import { openSlot } from '../database/pg-slot.mjs';
import { pgEnv } from '../support/pg-env.mjs';

test('read path loads boot, settings, actors, audit, plugins, outbox and numbers', { timeout: 60000 }, async (t) => {
  const env = pgEnv();
  if (!env.ok) {
    t.skip(env.reason);
    return;
  }
  const dataDir = process.env[envName('DATA_DIR')];
  if (!dataDir || !fs.existsSync(dataDir)) {
    t.skip('not run: DATA_DIR is not set to a prepared instance');
    return;
  }
  const config = loadConfig(process.env);
  const anchor = await openSystemStore({ dataDir: config.paths.dataDir });
  t.after(() => anchor.close());
  const record = await readBootRecord(anchor);
  assert.equal(record?.provider, 'postgres');
  assert.equal(record?.state, 'active');

  const row = await readConnection(anchor, 'active');
  assert.ok(row);
  const keyring = await resolveKeyring({
    masterKey: config.masterKey,
    masterKeyPrevious: config.masterKeyPrevious,
    dataDir: config.paths.dataDir,
    firstInstall: false,
  });
  const connection = openConnection({ keyring, sealed: row.sealed });
  const slot = await openSlot();
  t.after(() => slot.close());
  const store = await createProviderStore({
    call: (handler, input) => slot.call(handler, input),
    connection,
    role: 'runtime',
  });
  t.after(() => store.close());

  assert.ok(await store.get('SELECT COUNT(*) AS c FROM settings'));
  assert.ok(await store.get('SELECT COUNT(*) AS c FROM actors'));
  assert.ok(await store.get('SELECT COUNT(*) AS c FROM audit_log'));
  assert.ok(await store.get('SELECT COUNT(*) AS c FROM plugin_registry'));
  assert.ok(await store.get('SELECT COUNT(*) AS c FROM event_outbox'));
  assert.ok(await store.get('SELECT COUNT(*) AS c FROM number_series'));

  await assert.rejects(
    store.run(`INSERT INTO settings (id) VALUES ('write-not-allowed')`),
    /./,
    'the read-path suite must not write',
  );
});
