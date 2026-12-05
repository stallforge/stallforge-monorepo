import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MANIFEST_SCHEMA, normalizeManifest, validateManifest } from '../src/manifest/validate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins', name, 'plugin.json'), 'utf8'));

test('required true and false validate and normalize to the boolean; a missing one normalizes to false', () => {
  for (const value of [true, false]) {
    const result = validateManifest({ ...fixture('hello'), required: value });
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.equal(result.manifest.required, value);
  }
  assert.equal(validateManifest(fixture('hello')).manifest.required, false);
  assert.equal(normalizeManifest(fixture('hello')).required, false);
});

test('required must be a boolean, with a readable error that names the field', () => {
  for (const bad of ['yes', 1, null, 'true']) {
    const result = validateManifest({ ...fixture('hello'), required: bad });
    assert.equal(result.ok, false, String(bad));
    assert.ok(
      result.errors.some((text) => text.startsWith('/required:') && text.includes('boolean')),
      result.errors.join('; '),
    );
  }
});

test('the schema declares required, the kitchen-sink manifest uses it, and the fixtures ask for the current sdk range', () => {
  assert.equal(MANIFEST_SCHEMA.properties.required.type, 'boolean');
  assert.equal(fixture('kitchen-sink').required, false);
  for (const name of ['hello', 'postgres', 'kitchen-sink']) assert.equal(fixture(name).sdk, '^0.4.0', name);
});
