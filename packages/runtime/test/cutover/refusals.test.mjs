import assert from 'node:assert/strict';
import test from 'node:test';
import { CutoverError, createCutover } from '../../src/cutover/engine.mjs';
import { readMarker } from '../../src/cutover/marker.mjs';
import { readConnection } from '../../src/store/boot-connection.mjs';
import { flipBootRecord, readBootRecord } from '../../src/store/boot-record.mjs';
import { freshTarget, openSeededCutover, skipPg } from './helpers.mjs';

test('refusals leave no candidate and no marker', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate, raw } = await openSeededCutover(t, { audit: 5 });
  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
  });

  await raw.exec(`CREATE TABLE p_demo (id TEXT PRIMARY KEY, scope_key TEXT NOT NULL)`);
  await raw.run(`INSERT INTO p_demo (id, scope_key) VALUES ('1', 'x')`);
  await assert.rejects(
    () => cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin }),
    (error) => error instanceof CutoverError && error.code === 'plugin_data_present',
  );
  assert.equal(await readConnection(anchor, 'candidate'), null);
  await raw.run(`DELETE FROM p_demo`);

  /** @type {Array<() => void>} */
  const unlocks = [];
  const busy = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: async () => {
      await new Promise((resolve) => {
        unlocks.push(resolve);
      });
      throw new Error('stop after busy was observed');
    },
  });
  const first = busy.run({ connection: targetEnv.connection, plugin: targetEnv.plugin });
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(busy.busy(), true);
  await assert.rejects(
    () => busy.run({ connection: targetEnv.connection, plugin: targetEnv.plugin }),
    (error) => error instanceof CutoverError && error.code === 'busy',
  );
  for (const unlock of unlocks) unlock();
  await assert.rejects(
    () => first,
    (error) => error instanceof CutoverError && error.code === 'copy_failed',
  );

  await anchor.transaction(async (tx) => {
    const now = await readBootRecord(tx);
    await flipBootRecord(tx, { expectedGeneration: now.generation, state: 'migrating', migrationId: 'x' });
  });
  await assert.rejects(
    () => cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin }),
    (error) => error instanceof CutoverError && error.code === 'not_ready',
  );
});

test('non-empty target with a foreign table is refused and the foreign row survives', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate } = await openSeededCutover(t, { audit: 5 });
  const targetEnv = await freshTarget(t);
  const prep = await targetEnv.openTarget(targetEnv.connection);
  await prep.ownerCall('query', {
    role: 'owner',
    sql: `CREATE TABLE foreign_keep (id TEXT PRIMARY KEY)`,
    params: [],
    mode: 'run',
  });
  await prep.ownerCall('query', {
    role: 'owner',
    sql: `INSERT INTO foreign_keep (id) VALUES ('keep-1')`,
    params: [],
    mode: 'run',
  });
  await prep.close().catch(() => {});

  const before = await readBootRecord(anchor);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
  });
  await assert.rejects(
    () => cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin }),
    (error) =>
      error instanceof CutoverError &&
      error.code === 'target_not_empty' &&
      Array.isArray(error.details?.objects) &&
      error.details.objects.includes('foreign_keep'),
  );

  const record = await readBootRecord(anchor);
  assert.equal(record.provider, 'sqlite');
  assert.equal(record.state, 'active');
  assert.equal(record.generation, before.generation);
  assert.equal(await readConnection(anchor, 'candidate'), null);

  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));
  assert.equal(await readMarker(owner.ownerCall), null);
  const kept = await owner.ownerStore.get(`SELECT id FROM foreign_keep WHERE id = 'keep-1'`);
  assert.equal(kept?.id, 'keep-1');
  const ledger = await owner.ownerStore
    .all(
      `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'cutover_ledger'`,
    )
    .catch(() => []);
  assert.equal(ledger.length, 0);
});

test('dry run refuses a schema that already holds a foreign function', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate } = await openSeededCutover(t, { audit: 5 });
  const targetEnv = await freshTarget(t);
  const prep = await targetEnv.openTarget(targetEnv.connection);
  await prep.ownerCall('query', {
    role: 'owner',
    sql: `CREATE FUNCTION foreign_fn() RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$`,
    params: [],
    mode: 'run',
  });
  await prep.close().catch(() => {});

  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
  });
  await assert.rejects(
    () => cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin, dryRun: true }),
    (error) => error instanceof CutoverError && error.code === 'target_not_empty',
  );

  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));
  const fns = await owner.ownerStore.all(
    `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = current_schema() AND p.proname = 'foreign_fn'`,
  );
  assert.equal(fns.length, 1);
  assert.equal((await readBootRecord(anchor)).provider, 'sqlite');
});

test('dry-run rollback leaves a foreign table created after prepare', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate } = await openSeededCutover(t, { audit: 20 });
  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
    chunkRows: 50,
    onPoint: async (name) => {
      if (name !== 'gate_closed') return;
      const mid = await targetEnv.openTarget(targetEnv.connection);
      try {
        await mid.ownerCall('query', {
          role: 'owner',
          sql: `CREATE TABLE foreign_mid (id TEXT PRIMARY KEY)`,
          params: [],
          mode: 'run',
        });
        await mid.ownerCall('query', {
          role: 'owner',
          sql: `INSERT INTO foreign_mid (id) VALUES ('mid-1')`,
          params: [],
          mode: 'run',
        });
      } finally {
        await mid.close().catch(() => {});
      }
    },
  });

  const result = await cutover.run({
    connection: targetEnv.connection,
    plugin: targetEnv.plugin,
    dryRun: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.dry_run, true);

  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));
  assert.equal(await readMarker(owner.ownerCall), null);
  const mid = await owner.ownerStore.get(`SELECT id FROM foreign_mid WHERE id = 'mid-1'`);
  assert.equal(mid?.id, 'mid-1');
  const leftovers = await owner.ownerStore.all(
    `SELECT table_name AS name FROM information_schema.tables
     WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
       AND table_name NOT IN ('foreign_mid')
     ORDER BY table_name`,
  );
  assert.equal(leftovers.length, 0);
});
