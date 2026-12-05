import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { KernelError } from '../../src/kernel/errors.mjs';
import { createStageState } from '../../src/setup/stage.mjs';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { freshTarget, skipPg } from '../cutover/helpers.mjs';

test('refresh refuses a stored commerce stage on sqlite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-'));
  const { store } = await prepareSystemStore({ dataDir: dir });
  await store.run(`UPDATE instance_stage SET stage = 'commerce' WHERE id = 'instance'`).catch(async () => {
    await store.run(
      `INSERT INTO instance_stage (id, stage, updated_at) VALUES ('instance', 'commerce', '2026-01-01T00:00:00.000Z')`,
    );
  });
  // ensure row exists
  const row = await store.get(`SELECT stage FROM instance_stage WHERE id = 'instance'`);
  if (row === null) {
    await store.run(
      `INSERT INTO instance_stage (id, stage, updated_at) VALUES ('instance', 'commerce', '2026-01-01T00:00:00.000Z')`,
    );
  } else {
    await store.run(`UPDATE instance_stage SET stage = 'commerce' WHERE id = 'instance'`);
  }
  const stage = createStageState({ store });
  await assert.rejects(
    () => stage.refresh(),
    (error) => error instanceof KernelError && error.code === 'stage_unsupported',
  );
  await store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('refresh accepts a stored commerce stage on postgres', { skip: skipPg }, async (t) => {
  const target = await freshTarget(t);
  const opened = await target.openTarget(target.connection);
  await opened.migrate({});
  t.after(() => opened.close().catch(() => {}));
  await opened.ownerStore.run(
    `INSERT INTO instance_stage (id, stage, updated_at) VALUES ('instance', 'commerce', '2026-01-01T00:00:00.000Z')`,
  );
  const stage = createStageState({ store: opened.ownerStore });
  assert.equal(await stage.refresh(), 'commerce');
  assert.equal(stage.current(), 'commerce');

  await opened.ownerStore.transaction(async (tx) => {
    await stage.moveTo(tx, 'commerce');
  });
});
