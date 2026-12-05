import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import surface from '#contracts/public-surface.json' with { type: 'json' };
import { METHODS } from '../src/facade.mjs';
import * as index from '../src/index.mjs';
import { SDK_SURFACE } from '../src/surface.mjs';
import { mergeSdkEntries, sdkDifferences } from '../tools/surface-sync.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('entries are unique and each has a kind, a signature and a stability', () => {
  const ids = SDK_SURFACE.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of SDK_SURFACE) {
    assert.ok(['method', 'module', 'export', 'subpath'].includes(item.kind), item.id);
    assert.ok(item.signature.length > 5, item.id);
    assert.ok(['stable', 'experimental'].includes(item.stability), item.id);
  }
});

test('every facade method has a stable entry and no entry names a method that does not exist', () => {
  const methods = SDK_SURFACE.filter((item) => item.kind === 'method');
  assert.deepEqual(methods.map((item) => item.id.slice(4)).sort(), Object.keys(METHODS).sort());
  assert.ok(methods.every((item) => item.stability === 'stable'));
});

test('every export of the package has an entry and no entry names an export that does not exist', () => {
  const exports = SDK_SURFACE.filter((item) => item.kind === 'export').map((item) =>
    item.id.slice('sdk:export.'.length),
  );
  assert.deepEqual(exports.sort(), Object.keys(index).sort());
});

test('the module contract entries cover activate, dispose, handlers, context, plain data, plain error and webhook', () => {
  const ids = SDK_SURFACE.filter((item) => item.kind === 'module')
    .map((item) => item.id)
    .sort();
  assert.deepEqual(ids, [
    'sdk:plugin.activate',
    'sdk:plugin.context',
    'sdk:plugin.dispose',
    'sdk:plugin.handlers',
    'sdk:rules.plain-data',
    'sdk:rules.plain-error',
    'sdk:rules.webhook',
  ]);
});

test('the contracts list holds exactly these entries with these hashes', () => {
  assert.deepEqual(sdkDifferences(surface), [], 'run npm run surface:write, then commit the contracts list');
});

test('negative control: a changed signature or a missing entry is found', () => {
  const changed = structuredClone(surface);
  const target = changed.entries.find((item) => item.id === 'sdk:data.get');
  target.signature_hash = 'f'.repeat(64);
  assert.ok(sdkDifferences(changed).includes('sdk:data.get: differs'));
  const dropped = { ...surface, entries: surface.entries.filter((item) => item.id !== 'sdk:data.get') };
  assert.ok(sdkDifferences(dropped).includes('sdk:data.get: not listed'));
  assert.deepEqual(sdkDifferences(mergeSdkEntries(dropped)), []);
});

test('the check command passes on the current tree', () => {
  const result = spawnSync('node', ['tools/surface-sync.mjs', '--check'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('every subpath export has an entry and no entry names a subpath that does not exist', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const exported = Object.keys(pkg.exports)
    .filter((key) => key !== '.' && key !== './package.json')
    .map((key) => key.slice(2))
    .sort();
  const listed = SDK_SURFACE.filter((item) => item.kind === 'subpath')
    .map((item) => item.id.slice('sdk:subpath.'.length))
    .sort();
  assert.deepEqual(listed, exported);
});
