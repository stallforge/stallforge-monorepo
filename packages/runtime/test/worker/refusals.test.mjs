import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareSystemStore } from '../../src/store/index.mjs';
import { checkWorkerSetup, WorkerRefusal } from '../../src/worker/preconditions.mjs';
import { tempDir } from '../kernel/helpers.mjs';
import { skipPg, spawnRuntime, variable } from './helpers.mjs';

test('checkWorkerSetup refuses cache polling off and non-postgres records', () => {
  assert.throws(
    () => checkWorkerSetup({ config: { cachePollMs: 0 }, record: { provider: 'postgres', state: 'active' } }),
    (error) => error instanceof WorkerRefusal && /cache/.test(error.message),
  );
  assert.throws(
    () => checkWorkerSetup({ config: { cachePollMs: 1000 }, record: { provider: 'sqlite', state: 'active' } }),
    (error) => error instanceof WorkerRefusal && /sqlite/.test(error.message),
  );
  assert.throws(
    () => checkWorkerSetup({ config: { cachePollMs: 1000 }, record: null }),
    (error) => error instanceof WorkerRefusal,
  );
});

test('worker exits 2 when there is no system database file', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-missing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proc = spawnRuntime(t, 'worker', {
    ...variable('DATA_DIR', dir),
    ...variable('MASTER_KEY', `ktest:${Buffer.alloc(32).toString('base64')}`),
    ...variable('CACHE_POLL_MS', '1000'),
  });
  const exit = await proc.waitExit();
  assert.equal(exit.code, 2);
  assert.ok(proc.lines.some((line) => /existing system store|worker needs/i.test(line.text ?? line.msg ?? '')));
  assert.equal(fs.existsSync(path.join(dir, 'system.db')), false);
});

test('worker exits 2 for an active sqlite boot record', {
  skip: skipPg,
}, async (t) => {
  const dir = tempDir(t);
  await prepareSystemStore({ dataDir: dir });
  const proc = spawnRuntime(t, 'worker', {
    ...variable('DATA_DIR', dir),
    ...variable('MASTER_KEY', `ktest:${Buffer.alloc(32).toString('base64')}`),
    ...variable('CACHE_POLL_MS', '1000'),
  });
  const exit = await proc.waitExit();
  assert.equal(exit.code, 2);
  const text = proc.lines.map((line) => line.text ?? line.msg ?? JSON.stringify(line)).join('\n');
  assert.match(text, /sqlite/i);
});
