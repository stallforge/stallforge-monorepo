import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildContext, linkedSiblings } from '../../tools/image-context.mjs';

function tree(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const put = (file, text = 'x') => {
    fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
    fs.writeFileSync(path.join(base, file), text);
  };
  put('runtime/package.json', JSON.stringify({ name: 'r', dependencies: { a: 'file:../alpha', b: '1.0.0' } }));
  put('runtime/package-lock.json', '{}');
  put('runtime/src/main.mjs');
  put('runtime/migrations/core/0001_x.sql');
  put('runtime/test/secret-test-data.txt');
  put('runtime/.env', 'SHOULD_NOT_COPY=1');
  put('runtime/node_modules/dep/index.js');
  put('runtime/.git/config');
  put('runtime/Dockerfile', 'FROM scratch\n');
  put('alpha/package.json', JSON.stringify({ name: 'a', dependencies: { c: 'file:../beta' } }));
  put('alpha/src/index.mjs');
  put('alpha/node_modules/x/index.js');
  put('alpha/.local/test-credentials.md');
  put('beta/package.json', JSON.stringify({ name: 'c' }));
  put('beta/index.mjs');
  return base;
}

test('the context keeps the sibling layout, follows links of links, and excludes tests, secrets, git data and node_modules', (t) => {
  const base = tree(t);
  const root = path.join(base, 'runtime');
  assert.deepEqual(
    linkedSiblings(root).map((dir) => path.basename(dir)),
    ['alpha', 'beta'],
  );
  const out = path.join(base, 'out');
  assert.deepEqual(buildContext({ root, out }).siblings, ['alpha', 'beta']);
  const has = (file) => fs.existsSync(path.join(out, file));
  for (const file of [
    'runtime/package.json',
    'runtime/package-lock.json',
    'runtime/src/main.mjs',
    'runtime/migrations/core/0001_x.sql',
    'alpha/src/index.mjs',
    'beta/index.mjs',
    'Dockerfile',
    '.dockerignore',
  ])
    assert.ok(has(file), file);
  for (const file of [
    'runtime/test',
    'runtime/.env',
    'runtime/node_modules',
    'runtime/.git',
    'alpha/node_modules',
    'alpha/.local',
  ])
    assert.ok(!has(file), file);
});

test('a monorepo runtime root copies the lockfile and workspace packages', () => {
  const runtimeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-mono-'));
  try {
    const result = buildContext({ root: runtimeRoot, out });
    assert.equal(result.mode, 'monorepo');
    assert.ok(fs.existsSync(path.join(out, 'package-lock.json')));
    assert.ok(fs.existsSync(path.join(out, 'packages/runtime/src/container.mjs')));
    assert.ok(fs.existsSync(path.join(out, 'packages/contracts/package.json')));
    assert.ok(fs.existsSync(path.join(out, 'packages/plugin-sdk/package.json')));
    assert.ok(fs.existsSync(path.join(out, 'Dockerfile')));
    assert.ok(!fs.existsSync(path.join(out, 'packages/runtime/test')));
    assert.ok(!fs.existsSync(path.join(out, 'packages/runtime/node_modules')));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a monorepo context out folder under the runtime package is refused', () => {
  const runtimeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const out = path.join(runtimeRoot, '.image-context-nested');
  assert.throws(() => buildContext({ root: runtimeRoot, out }), /must not sit under a workspace package/);
});
