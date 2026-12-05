import assert from 'node:assert/strict';
import test from 'node:test';
import { runDoctor } from '../../src/ops/doctor.mjs';
import { tempDir, variable } from '../kernel/helpers.mjs';

test('doctor reports database-tls ok when there is no store yet', async (t) => {
  const dir = tempDir(t);
  const report = await runDoctor({
    env: { ...variable('DATA_DIR', dir), ...variable('MASTER_KEY', `ktest:${Buffer.alloc(32).toString('base64')}`) },
  });
  const row = report.checks.find((item) => item.id === 'database-tls');
  assert.ok(row);
  assert.equal(row.status, 'ok');
});
