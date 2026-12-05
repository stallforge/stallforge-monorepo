import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkWriters } from '../../tools/check-writers.mjs';

test('check-writers fails a fixture outside the allow-list and passes the real tree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'writers-'));
  fs.mkdirSync(path.join(root, 'src/evil'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src/cutover'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/evil/bad.mjs'), 'export const x = sqliteStore;\n');
  fs.writeFileSync(path.join(root, 'src/cutover/engine.mjs'), 'export const x = sqliteStore;\n');
  const bad = checkWriters(root);
  assert.ok(bad.violations.some((v) => v.includes('src/evil/bad.mjs')));
  assert.ok(!bad.violations.some((v) => v.includes('src/cutover/engine.mjs')));
  fs.rmSync(root, { recursive: true, force: true });

  const real = checkWriters(path.resolve(fileURLToPath(new URL('../..', import.meta.url))));
  assert.deepEqual(real.violations, []);
});
