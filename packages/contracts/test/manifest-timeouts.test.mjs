import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MIGRATION_TIMEOUTS, normalizeManifest, validateManifest } from '../src/manifest/validate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = () => JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins/hello/plugin.json'), 'utf8'));

test('the timeout table carries default, min and max for both timeouts', () => {
  assert.deepEqual(MIGRATION_TIMEOUTS, {
    lock: { default: 5000, min: 100, max: 30000 },
    statement: { default: 30000, min: 1000, max: 120000 },
  });
});

test('valid timeouts at the default and at both bounds are accepted and normalize to themselves', () => {
  for (const [lock, statement] of [
    [5000, 30000],
    [100, 1000],
    [30000, 120000],
  ]) {
    const manifest = { ...base(), lock_timeout_ms: lock, statement_timeout_ms: statement };
    const result = validateManifest(manifest);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    const normal = normalizeManifest(manifest);
    assert.equal(normal.lock_timeout_ms, lock);
    assert.equal(normal.statement_timeout_ms, statement);
  }
});

test('absent timeouts normalize to 5000 and 30000', () => {
  const manifest = base();
  assert.equal(manifest.lock_timeout_ms, undefined);
  assert.equal(validateManifest(manifest).ok, true);
  const normal = normalizeManifest(manifest);
  assert.equal(normal.lock_timeout_ms, 5000);
  assert.equal(normal.statement_timeout_ms, 30000);
});

test('out of range, string and float values are refused with the field path', () => {
  const cases = [
    ['lock_timeout_ms', 99],
    ['lock_timeout_ms', 30001],
    ['statement_timeout_ms', 999],
    ['statement_timeout_ms', 120001],
    ['lock_timeout_ms', '5000'],
    ['statement_timeout_ms', 1000.5],
  ];
  for (const [field, value] of cases) {
    const result = validateManifest({ ...base(), [field]: value });
    assert.equal(result.ok, false, `${field}=${value}`);
    assert.ok(
      result.errors.some((error) => JSON.stringify(error).includes(field)),
      `${field}=${value}: ${JSON.stringify(result.errors)}`,
    );
  }
});
