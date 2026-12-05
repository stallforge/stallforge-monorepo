import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tool = path.join(root, 'tools/check-scope.mjs');

test('check-scope passes on the repository', () => {
  const result = spawnSync(process.execPath, [tool], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('check-scope fails unclassified, wrongly listed and short-reason tables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-check-'));
  fs.mkdirSync(path.join(dir, 'migrations/core'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'migrations/core/0001_sample.sql'),
    `CREATE TABLE lonely (id TEXT PRIMARY KEY);\nCREATE TABLE both (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  store_id TEXT NOT NULL
);\n`,
  );
  fs.writeFileSync(
    path.join(dir, 'tools/scope-tables.json'),
    JSON.stringify({
      instance: [
        { table: 'both', reason: 'should not list a scoped table' },
        { table: 'ghost', reason: 'table that no longer exists in migrations' },
        { table: 'lonely', reason: 'short' },
      ],
    }),
  );
  fs.copyFileSync(tool, path.join(dir, 'tools/check-scope.mjs'));
  const result = spawnSync(process.execPath, [path.join(dir, 'tools/check-scope.mjs')], {
    cwd: dir,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /lonely/);
  assert.match(result.stderr, /both/);
  assert.match(result.stderr, /ghost/);
  fs.rmSync(dir, { recursive: true, force: true });
});
