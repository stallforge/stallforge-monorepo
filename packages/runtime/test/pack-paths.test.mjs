import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(root, '../..');

function packedPaths(cwd) {
  const result = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`npm pack failed in ${cwd}: ${result.stderr || result.stdout}`);
  }
  const parsed = JSON.parse(result.stdout);
  /** @type {string[]} */
  const files = [];
  const collect = (entry) => {
    if (!entry || typeof entry !== 'object') return;
    if (Array.isArray(entry.files)) {
      for (const file of entry.files) files.push(String(file.path ?? file));
    }
  };
  if (Array.isArray(parsed)) {
    for (const entry of parsed) collect(entry);
  } else {
    for (const value of Object.values(parsed)) collect(value);
  }
  return files;
}

test('runtime pack listing has no .cursor paths', () => {
  const files = packedPaths(root);
  assert.ok(files.length > 0);
  for (const file of files) {
    assert.doesNotMatch(file, /^\.cursor\//, file);
  }
});

test('database-postgres pack listing has no .cursor paths when present', (t) => {
  const sibling = path.join(monorepoRoot, 'plugins/database-postgres');
  if (!fs.existsSync(sibling)) {
    t.skip('database-postgres package not present');
    return;
  }
  const files = packedPaths(sibling);
  assert.ok(files.length > 0);
  for (const file of files) {
    assert.doesNotMatch(file, /^\.cursor\//, file);
  }
});
