import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { StoreError } from '../../src/store/errors.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { createAnchorStore } from '../../src/store/retired-store.mjs';

const READ_ONLY = new Set([
  'kind',
  'path',
  'info',
  'hookFailures',
  'get',
  'all',
  'afterCommit',
  'close',
  'retire',
  'isRetired',
]);

test('every writing method of a retired store rejects', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-enum-'));
  const { store: raw } = await prepareSystemStore({ dataDir: dir });
  const store = createAnchorStore(raw);
  store.retire();

  for (const name of Object.getOwnPropertyNames(store)) {
    if (READ_ONLY.has(name)) continue;
    assert.ok(['exec', 'run', 'transaction'].includes(name), `unlisted method ${name}: classify it`);
  }

  await assert.rejects(
    () =>
      store.run(
        `INSERT INTO audit_log (id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id)
         VALUES ('x', '2026-01-01T00:00:00.000Z', 'system', 't', 't', 't', NULL, NULL, 'success', '{}', NULL)`,
      ),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await assert.rejects(
    () => store.transaction((tx) => tx.run(`UPDATE audit_log SET id = id WHERE id = 'missing'`)),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await assert.rejects(
    () => store.exec('SELECT 1; DROP TABLE audit_log'),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await assert.rejects(
    () => store.run('ATTACH DATABASE ":memory:" AS other'),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await assert.rejects(
    () => store.run('DETACH DATABASE other'),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await assert.rejects(
    () => store.run('VACUUM'),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await assert.rejects(
    () => store.run('PRAGMA busy_timeout = 1'),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );

  await store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('retired store allows boot-table writes and refuses everything else', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-'));
  const { store: raw } = await prepareSystemStore({ dataDir: dir });
  const store = createAnchorStore(raw);

  await store.run(
    `INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
     VALUES ('pre', 'pre@example.invalid', 'pre@example.invalid', 0, 'Pre', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
  );
  const before = await store.get('SELECT COUNT(*) AS n FROM identities');

  store.retire();
  assert.equal(store.isRetired(), true);

  await store.get('SELECT 1 AS ok');
  await store.all('SELECT name FROM sqlite_master LIMIT 1');
  await store.exec('BEGIN');
  await store.exec('COMMIT');
  await store.all('WITH x AS (SELECT 1 AS n) SELECT * FROM x');
  await store.all('PRAGMA table_info(identities)');

  await store.run(
    `INSERT INTO boot_recovery (id, token_hash, created_at) VALUES (1, 'tok', '2026-01-01T00:00:00.000Z')
     ON CONFLICT(id) DO UPDATE SET token_hash = excluded.token_hash`,
  );
  await store.run(`UPDATE boot_record SET updated_at = ? WHERE id = 1`, ['2026-12-03T00:00:00.000Z']);

  const refuse = async (sql) => {
    await assert.rejects(
      () => store.run(sql),
      (error) => error instanceof StoreError && error.code === 'store_retired',
    );
  };

  await refuse(`INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
    VALUES ('x', 'x@example.invalid', 'x@example.invalid', 0, 'X', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
  await refuse(`UPDATE identities SET display_name = 'no' WHERE id = 'pre'`);
  await refuse(`DELETE FROM identities WHERE id = 'pre'`);
  await refuse(`REPLACE INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
    VALUES ('pre', 'pre@example.invalid', 'pre@example.invalid', 0, 'Pre', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
  await refuse(`WITH x AS (SELECT 1) INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
    SELECT 'y', 'y@example.invalid', 'y@example.invalid', 0, 'Y', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'`);
  await refuse('CREATE TABLE nope (id TEXT)');
  await refuse('DROP TABLE identities');
  await refuse('ATTACH DATABASE ":memory:" AS other');
  await refuse('PRAGMA busy_timeout = 1');
  await refuse(`SELECT 1; INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
    VALUES ('z', 'z@example.invalid', 'z@example.invalid', 0, 'Z', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
  await refuse(
    `UPDATE boot_record SET updated_at = '2026-12-03T00:00:00.000Z' WHERE id = 1; DELETE FROM identities WHERE id = 'pre'`,
  );

  const after = await store.get('SELECT COUNT(*) AS n FROM identities');
  assert.equal(Number(after.n), Number(before.n));

  await store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
