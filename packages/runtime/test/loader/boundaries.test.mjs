import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src/loader');
const FORBIDDEN = [
  /host-fake/,
  /testkit/,
  /plugin-sdk\/src/,
  /from '#sdk\/(?!scan'|host-contract')/,
  /node:sqlite/,
  /node:child_process/,
  /node:worker_threads/,
];

test('loader sources import only what the kernel may use', () => {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.mjs'));
  assert.ok(files.length >= 10);
  for (const name of files) {
    const imports = fs
      .readFileSync(path.join(dir, name), 'utf8')
      .split('\n')
      .filter((line) => /^\s*(import|export)\b.*\bfrom\b/.test(line) || /\bimport\(/.test(line));
    for (const line of imports)
      for (const pattern of FORBIDDEN) assert.equal(pattern.test(line), false, `${name}: ${line}`);
  }
});

test('loader sources name no plugin and carry no registry of plugin names', () => {
  for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.mjs'))) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    assert.equal(/plugin-(postgres|payment|search|stripe)/.test(text), false, name);
  }
});
