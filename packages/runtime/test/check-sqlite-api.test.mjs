import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { checkSnapshot, collectApi, diffApi, missingUsed, SNAPSHOT_FILE } from '../tools/check-sqlite-api.mjs';

const fake = (extra = {}) => ({
  node: '24.15.0',
  exports: ['DatabaseSync', 'StatementSync'],
  DatabaseSync: ['close', 'exec', 'prepare'],
  StatementSync: ['all', 'get', 'run'],
  constants: [],
  ...extra,
});

test('diffs name added and removed members; a missing major, a changed surface and a missing used name fail', () => {
  assert.deepEqual(diffApi(fake(), fake()), []);
  assert.deepEqual(diffApi(fake(), fake({ DatabaseSync: ['backup', 'close', 'exec', 'prepare'] })), [
    'DatabaseSync: added backup',
  ]);
  assert.deepEqual(diffApi(fake(), fake({ StatementSync: ['all', 'get'] })), ['StatementSync: removed run']);
  assert.match(checkSnapshot({ format: 1, byMajor: {} }, fake())[0], /--write/);
  const snapshot = { format: 1, byMajor: { 24: fake() } };
  assert.deepEqual(checkSnapshot(snapshot, fake(), ['DatabaseSync.exec', 'module.DatabaseSync']), []);
  assert.equal(checkSnapshot(snapshot, fake({ DatabaseSync: ['close', 'exec'] })).length, 1);
  assert.equal(missingUsed(['DatabaseSync.vanished'], fake()).length, 1);
});

test('the recorded snapshot matches the Node that runs the tests', () => {
  assert.deepEqual(checkSnapshot(JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8')), collectApi()), []);
});
