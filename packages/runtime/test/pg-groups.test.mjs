// Grouping of postgres test files: each file appears in exactly one list.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { CONFORMANCE_GROUPS } from '#sdk/conformance';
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
  assert.equal(worker.length, 9);

  const seen = new Map();
  for (const [group, files] of [
    ['parallel', parallel],
    ['serial', serial],
    ['worker', worker],
  ]) {
    for (const file of files) {
      assert.equal(existsSync(file), true, `missing ${file}`);
      assert.equal(seen.has(file), false, `${file} listed in ${seen.get(file)} and ${group}`);
      seen.set(file, group);
    }
  }

  assert.ok(serial.includes('test/database/provider-contract.test.mjs'));
  assert.ok(serial.includes('test/conformance-pg.test.mjs'));
  assert.ok(serial.includes('test/conformance-pg-merge.test.mjs'));
  assert.equal(serial.at(-1), 'test/conformance-pg-merge.test.mjs');
  assert.equal(serial.length, 3);
});

test('every conformance group appears in exactly one list entry; group file and merge file are listed', () => {
  const { conformance, serial } = listJson();
  assert.ok(Array.isArray(conformance));
  assert.equal(conformance.length, CONFORMANCE_GROUPS.length);
  const seen = new Map();
  for (const entry of conformance) {
    assert.ok(CONFORMANCE_GROUPS.includes(entry.group), `unknown group ${entry.group}`);
    assert.equal(seen.has(entry.group), false, `group ${entry.group} listed twice`);
    seen.set(entry.group, entry);
    assert.equal(entry.file, 'test/conformance-pg-group.test.mjs');
    assert.ok(existsSync(entry.file));
  }
  for (const group of CONFORMANCE_GROUPS) assert.ok(seen.has(group), `missing ${group}`);
  assert.ok(serial.includes('test/conformance-pg-merge.test.mjs'));
  assert.ok(existsSync('test/conformance-pg-group.test.mjs'));
});

test('default list output is parallel then serial space-separated', () => {
  const { parallel, serial } = listJson();
  const result = spawnSync(process.execPath, ['tools/list-pg-tests.mjs'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(result.stdout.trim(), [...parallel, ...serial].join(' '));
});
