import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  clearFormCache,
  compileForm,
  FORM_VALIDATE_MAX_MS,
  loadGroup,
  mergeValues,
  validateValues,
} from '../../src/admin-api/settings/form.mjs';

const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/settings-form-plugin');

function fixtureManifest() {
  return JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
}

function compiledFixture() {
  const group = loadGroup({
    owner: 'settings-form-demo',
    manifest: fixtureManifest(),
    pluginDir: fixtureRoot,
  });
  assert.equal(group.error, null);
  const result = compileForm(group);
  assert.equal(result.ok, true, result.error);
  return result.compiled;
}

test('loadGroup uses schema files when settings_schema is set', () => {
  clearFormCache();
  const group = loadGroup({
    owner: 'settings-form-demo',
    manifest: fixtureManifest(),
    pluginDir: fixtureRoot,
  });
  assert.equal(group.source, 'schema');
  assert.equal(group.schema.properties.timeout_ms.maximum, 60000);
  assert.deepEqual(group.ui_schema.endpoint.visibleWhen, { equals: { field: 'mode', value: 'live' } });
});

test('loadGroup synthesizes from declared settings when no schema file', () => {
  const group = loadGroup({
    owner: 'declared-only',
    manifest: {
      name: 'declared-only',
      settings: [
        { key: 'label', type: 'string', required: true },
        { key: 'token', type: 'secret', required: true },
      ],
    },
  });
  assert.equal(group.source, 'declared');
  const compiled = compileForm(group);
  assert.equal(compiled.ok, true, compiled.error);
});

test('loadGroup source none when plugin has no settings', () => {
  const group = loadGroup({ owner: 'empty', manifest: { name: 'empty', settings: [] } });
  assert.equal(group.source, 'none');
});

test('compileForm refuses a schema over the byte cap', () => {
  const huge = 'a'.repeat(70_000);
  const group = {
    owner: 'big',
    source: 'schema',
    schema: { type: 'object', properties: { mode: { type: 'string', const: huge } } },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /exceeds|bytes/i);
});

test('compileForm refuses a remote $ref', () => {
  const group = {
    owner: 'remote',
    source: 'schema',
    schema: {
      type: 'object',
      properties: { mode: { $ref: 'https://example.test/schema.json' } },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /\$ref|remote/i);
});

test('compileForm refuses $data', () => {
  const group = {
    owner: 'data',
    source: 'schema',
    schema: {
      type: 'object',
      properties: { mode: { type: 'string', const: { $data: '1/other' } } },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /\$data/i);
});

test('compileForm refuses an unknown keyword under strict mode', () => {
  const group = {
    owner: 'weird',
    source: 'schema',
    schema: {
      type: 'object',
      properties: { mode: { type: 'string', totallyUnknownKeyword: true } },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /unknown|strict|totallyUnknownKeyword/i);
});

test('compileForm refuses a property that is not a declared setting', () => {
  const group = {
    owner: 'extra',
    source: 'schema',
    schema: {
      type: 'object',
      properties: { mode: { type: 'string' }, ghost: { type: 'string' } },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /ghost|not a declared/i);
});

test('compileForm refuses a type mismatch against the declared type', () => {
  const group = {
    owner: 'mismatch',
    source: 'schema',
    schema: {
      type: 'object',
      properties: { mode: { type: 'number' } },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /does not match/i);
});

test('compileForm refuses nested quantifier patterns from assertSafeSchema', () => {
  const group = {
    owner: 'redos',
    source: 'schema',
    schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', pattern: '(a+)+$', maxLength: 40 },
      },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const result = compileForm(group);
  assert.equal(result.ok, false);
  assert.match(result.error, /pattern|quantifier/i);
});

test('hidden required fields do not block validation', () => {
  const compiled = compiledFixture();
  const result = validateValues(
    compiled,
    { mode: 'sandbox', timeout_ms: 10 },
    { secrets: { api_key: 'secret-value' } },
  );
  assert.equal(result.valid, true, JSON.stringify(result.errors));
});

test('visible required fields still fail when missing', () => {
  const compiled = compiledFixture();
  const result = validateValues(compiled, { mode: 'live', timeout_ms: 10 }, { secrets: { api_key: 'secret-value' } });
  assert.equal(result.valid, false);
  assert.ok(
    result.errors.some((entry) => entry.path.includes('endpoint') || entry.params?.missingProperty === 'endpoint'),
  );
});

test('secret values never appear in mergeValues output from stored secrets map', () => {
  const merged = mergeValues({ mode: 'live', timeout_ms: 5 }, { timeout_ms: 9 });
  assert.deepEqual(merged, { mode: 'live', timeout_ms: 9 });
  assert.equal(Object.hasOwn(merged, 'api_key'), false);
});

test('unset required secret reports required unless stored or supplied', () => {
  const compiled = compiledFixture();
  const missing = validateValues(compiled, { mode: 'sandbox', timeout_ms: 10, endpoint: 'https://x.test' });
  assert.equal(missing.valid, false);
  assert.ok(missing.errors.some((entry) => entry.path === '/api_key' && entry.code === 'required'));

  const stored = validateValues(compiled, { mode: 'sandbox', timeout_ms: 10 }, { storedSecrets: { api_key: true } });
  assert.equal(stored.valid, true, JSON.stringify(stored.errors));

  const supplied = validateValues(
    compiled,
    { mode: 'sandbox', timeout_ms: 10 },
    { secrets: { api_key: 'x'.repeat(10) } },
  );
  assert.equal(supplied.valid, true, JSON.stringify(supplied.errors));
});

test('validation that exceeds the time cap answers bad_input', () => {
  const group = {
    owner: 'slow',
    source: 'schema',
    schema: {
      type: 'object',
      properties: {
        mode: { type: 'string', pattern: '^[a-z]+$', maxLength: 1000 },
      },
    },
    ui_schema: {},
    settings: [{ key: 'mode', type: 'string' }],
    error: null,
  };
  const compiled = compileForm(group);
  assert.equal(compiled.ok, true, compiled.error);

  // The guard measures wall time around the sync Ajv call; advance the clock past the cap.
  const realNow = Date.now;
  let calls = 0;
  Date.now = () => {
    calls += 1;
    return calls === 1 ? 0 : FORM_VALIDATE_MAX_MS + 1;
  };
  try {
    const result = validateValues(compiled.compiled, { mode: 'abc' });
    assert.equal(result.valid, false);
    assert.equal(result.errors[0]?.code, 'bad_input');
  } finally {
    Date.now = realNow;
  }
});
