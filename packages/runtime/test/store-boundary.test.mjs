import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { SQLITE_API_USED } from '../src/store/sqlite-used.mjs';
import { checkSnapshot, collectApi } from '../tools/check-sqlite-api.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sources(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, out);
    else if (entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

test('only the store adapter imports the SQLite module of Node', () => {
  const offenders = sources(path.join(root, 'src'))
    .filter((file) => fs.readFileSync(file, 'utf8').includes('node:sqlite'))
    .map((file) => path.relative(root, file).split(path.sep).join('/'));
  assert.deepEqual(offenders, ['src/store/sqlite-store.mjs']);
});

test('every member the adapter uses exists in the running Node', () => {
  const current = collectApi();
  assert.deepEqual(checkSnapshot({ byMajor: { [current.node.split('.')[0]]: current } }, current, SQLITE_API_USED), []);
});
