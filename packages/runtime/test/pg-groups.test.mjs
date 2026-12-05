import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { MAIN_FILE_COUNT } from '../tools/list-pg-tests.mjs';

function listJson() {
  const result = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--json'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test('every listed postgres file exists and appears in exactly one group', () => {
  const { parallel, serial, worker } = listJson();
  assert.equal(parallel.length + serial.length, MAIN_FILE_COUNT);
  assert.equal(parallel.length, 37);
  assert.equal(serial.length, 2);
  assert.equal(worker.length, 9);
  const seen = new Map();
  for (const [group, files] of [
    ['parallel', parallel],
    ['serial', serial],
    ['worker', worker],
  ]) {
    for (const file of files) {
      assert.ok(existsSync(file), `missing ${file}`);
      assert.equal(seen.has(file), false, `${file} listed more than once`);
      seen.set(file, group);
    }
  }
  assert.ok(serial.includes('test/database/provider-contract.test.mjs'));
  assert.ok(serial.includes('test/conformance-pg.test.mjs'));
});

test('default list output is parallel then serial space-separated', () => {
  const { parallel, serial } = listJson();
  const result = spawnSync(process.execPath, ['tools/list-pg-tests.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.trim(), [...parallel, ...serial].join(' '));
});
