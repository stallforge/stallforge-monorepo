import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { planTables } from '../../src/cutover/copy.mjs';
import { createCutover } from '../../src/cutover/engine.mjs';
import { MARKER_SQL, readMarker } from '../../src/cutover/marker.mjs';
import { openConnection, readConnection } from '../../src/store/boot-connection.mjs';
import { readBootRecord } from '../../src/store/boot-record.mjs';
import { StoreError } from '../../src/store/errors.mjs';
import { findDialectProblems } from '../../src/store/portable.mjs';
import { freshTarget, independentDigest, openSeededCutover, skipPg } from './helpers.mjs';

const migrationSql = fs.readFileSync(new URL('../../migrations/core/0100_cutover.sql', import.meta.url), 'utf8');

test('cutover migration is portable and marker bootstrap matches the ledger tables', () => {
  assert.deepEqual(findDialectProblems(migrationSql), []);
  const normalize = (sql) => sql.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim();
  assert.equal(
    normalize(MARKER_SQL.ledger),
    normalize(migrationSql.match(/CREATE TABLE IF NOT EXISTS cutover_ledger[\s\S]*?\);/)[0]),
  );
  assert.equal(
    normalize(MARKER_SQL.generation),
    normalize(migrationSql.match(/CREATE TABLE IF NOT EXISTS system_generation[\s\S]*?\);/)[0]),
  );
});

test('tracer: seeded SQLite store cuts over to real PostgreSQL, flips, and retires', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate, bootRecord, raw } = await openSeededCutover(t, { audit: 2_000 });
  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
    chunkRows: 200,
  });

  const beforeGen = bootRecord.generation;
  const result = await cutover.run({ connection: targetEnv.connection, plugin: targetEnv.plugin });
  assert.equal(result.ok, true);
  assert.equal(result.dry_run, false);
  assert.ok(result.migration_id);
  assert.ok(result.generation > beforeGen);
  assert.match(result.source_checksum, /^sha256:[0-9a-f]{64}$/);

  const record = await readBootRecord(anchor);
  assert.equal(record.provider, 'postgres');
  assert.equal(record.state, 'active');
  assert.equal(record.migrationId, result.migration_id);
  assert.equal(record.sourceChecksum, result.source_checksum);
  assert.ok(record.generation > beforeGen);

  // boot_record is copied while SQLite is still migrating, then flipped again on SQLite after
  // verification; digests for that table are asserted by the engine before the second flip.
  const plan = await planTables(anchor);
  const runtime = await (await targetEnv.openTarget(targetEnv.connection)).openRuntimeStore();
  t.after(() => runtime.close().catch(() => {}));

  for (const table of plan.tables.filter((row) => row.name !== 'boot_record')) {
    const source = await independentDigest(anchor, table);
    let copy;
    if (table.scoped) {
      const owner = await targetEnv.openTarget(targetEnv.connection);
      t.after(() => owner.close().catch(() => {}));
      copy = await owner.digestOf(table);
    } else {
      copy = await independentDigest(runtime, table);
    }
    assert.equal(copy.hex(), source.hex(), table.name);
    assert.equal(source.count, table.rows, table.name);
  }

  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));
  const marker = await readMarker(owner.ownerCall, { migrationId: result.migration_id });
  assert.equal(marker.state, 'active');
  const generation = await owner.ownerStore.get('SELECT generation FROM system_generation WHERE id = 1');
  assert.equal(Number(generation.generation), record.generation);

  assert.equal(anchor.isRetired(), true);
  await assert.rejects(
    () =>
      anchor.run(
        `INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
           VALUES ('nope', 'nope@example.invalid', 'nope@example.invalid', 0, 'Nope', 'staff', 'active', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      ),
    (error) => error instanceof StoreError && error.code === 'store_retired',
  );
  await anchor.run(`UPDATE boot_record SET updated_at = ? WHERE id = 1`, ['2026-12-03T12:00:00.000Z']);

  const active = await readConnection(anchor, 'active');
  assert.ok(active);
  const opened = openConnection({ keyring, sealed: active.sealed });
  assert.equal(opened.runtime_url, targetEnv.connection.runtime_url);
  const fileText = fs.readFileSync(raw.path);
  assert.equal(fileText.includes(targetEnv.runtimePassword), false);
});
