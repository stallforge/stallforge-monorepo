import assert from 'node:assert/strict';
import test from 'node:test';
import { createCutover } from '../../src/cutover/engine.mjs';
import { readMarker } from '../../src/cutover/marker.mjs';
import { readConnection } from '../../src/store/boot-connection.mjs';
import { readBootRecord } from '../../src/store/boot-record.mjs';
import { freshTarget, openSeededCutover, skipPg } from './helpers.mjs';

test('dry run leaves sqlite authoritative and the target empty', { skip: skipPg }, async (t) => {
  const { anchor, keyring, gate, bootRecord } = await openSeededCutover(t, { audit: 50 });
  const targetEnv = await freshTarget(t);
  const cutover = createCutover({
    anchor,
    gate,
    keyring,
    openTarget: targetEnv.openTarget,
    chunkRows: 100,
  });
  const before = { ...bootRecord };
  const result = await cutover.run({
    connection: targetEnv.connection,
    plugin: targetEnv.plugin,
    dryRun: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.dry_run, true);
  assert.ok(result.tables.length > 0);

  const record = await readBootRecord(anchor);
  assert.equal(record.provider, 'sqlite');
  assert.equal(record.state, 'active');
  assert.equal(record.generation, before.generation);
  assert.equal(record.migrationId, null);
  assert.equal(await readConnection(anchor, 'candidate'), null);
  assert.equal(gate.isHeld(), false);

  const owner = await targetEnv.openTarget(targetEnv.connection);
  t.after(() => owner.close().catch(() => {}));
  assert.equal(await readMarker(owner.ownerCall), null);
  const tables = await owner.ownerStore.all(
    `SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`,
  );
  assert.equal(tables.length, 0);
});
