import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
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
import { routes as settingsFormRoutes } from '../../src/admin-api/settings-form.routes.mjs';
import { createKernelLoader } from '../../src/kernel/loader-adapter.mjs';
import { adminSession, boot, tempDir, variable } from '../kernel/helpers.mjs';
import { writePlugin } from '../loader/helpers.mjs';

const fixtureRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/settings-form-plugin');

function fixtureManifest() {
  return JSON.parse(fs.readFileSync(path.join(fixtureRoot, 'plugin.json'), 'utf8'));
}

function compiledFixture({ requireSecret = false } = {}) {
  const manifest = fixtureManifest();
  if (requireSecret) {
    const secret = manifest.settings.find((item) => item.key === 'api_key');
    if (secret) secret.required = true;
  }
  const group = loadGroup({
    owner: 'settings-form-demo',
    manifest,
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
  const compiled = compiledFixture({ requireSecret: true });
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

const SECRET_NEEDLE = 'needle-settings-form-secret-7f3a91c2';

async function bootSettingsFormPlugin(t) {
  const dir = tempDir(t);
  const imageDir = tempDir(t);
  fs.mkdirSync(path.join(dir, 'plugins'), { recursive: true });
  const manifest = fixtureManifest();
  const source = fs.readFileSync(path.join(fixtureRoot, 'index.mjs'), 'utf8');
  const written = writePlugin(imageDir, 'settings-form-demo', {
    manifest: {
      type: manifest.type,
      capabilities: manifest.capabilities,
      settings: manifest.settings,
      settings_schema: manifest.settings_schema,
      ui_schema: manifest.ui_schema,
      actions: manifest.actions,
    },
    source,
  });
  fs.copyFileSync(path.join(fixtureRoot, 'settings.schema.json'), path.join(written.dir, 'settings.schema.json'));
  fs.copyFileSync(path.join(fixtureRoot, 'settings.ui.json'), path.join(written.dir, 'settings.ui.json'));
  fs.writeFileSync(
    path.join(dir, 'plugins.json'),
    JSON.stringify([
      {
        name: 'settings-form-demo',
        dir: path.join(imageDir, 'settings-form-demo'),
        enabled: true,
        trust: 'official',
      },
    ]),
  );
  const masterKey = `ktest:${randomBytes(32).toString('base64')}`;
  return boot(t, {
    dir,
    env: { ...variable('MASTER_KEY', masterKey) },
    imageDir,
    createLoader: (context) => createKernelLoader(context, { network: { allowLoopback: true } }),
  });
}

test('settings form routes declare setting:read and setting:write policies', () => {
  assert.deepEqual(
    settingsFormRoutes.map((route) => [`${route.method} ${route.path}`, route.policy]),
    [
      ['GET /api/admin/settings-form', { permission: 'setting:read' }],
      ['GET /api/admin/settings-form/:owner', { permission: 'setting:read' }],
      ['POST /api/admin/settings-form/:owner/validate', { permission: 'setting:write' }],
      ['PUT /api/admin/settings-form/:owner', { permission: 'setting:write' }],
    ],
  );
});

async function seedDefaultStore(store) {
  const at = '2030-01-01T00:00:00.000Z';
  await store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', 'default', ?)`,
    ['t1', 'Default', at],
  );
  await store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, 'active', 'default', ?)`,
    ['s1', 't1', 'Default store', at],
  );
}

test('form routes list, read, validate, save, conflict, and keep secrets out of dumps', async (t) => {
  const h = await bootSettingsFormPlugin(t);
  const admin = await adminSession(h);
  await seedDefaultStore(h.kernel.store);

  const listed = await h.call('GET', '/api/admin/settings-form', { token: admin.token });
  assert.equal(listed.status, 200);
  const listBody = await listed.json();
  assert.ok(listBody.groups.some((group) => group.owner === 'core'));
  assert.ok(listBody.groups.some((group) => group.owner === 'settings-form-demo' && group.source === 'schema'));

  const read = await h.call('GET', '/api/admin/settings-form/settings-form-demo', { token: admin.token });
  assert.equal(read.status, 200);
  const form = await read.json();
  assert.equal(form.source, 'schema');
  assert.equal(form.secrets.api_key.set, false);
  assert.equal(Object.hasOwn(form.values, 'api_key'), false);
  assert.ok(form.actions.some((action) => action.id === 'ping' && action.needs_saved_values === true));
  const version = form.version;

  const dry = await h.call('POST', '/api/admin/settings-form/settings-form-demo/validate', {
    token: admin.token,
    body: {
      values: { mode: 'sandbox', timeout_ms: 12 },
      secrets: { api_key: SECRET_NEEDLE },
    },
  });
  assert.equal(dry.status, 200);
  assert.equal((await dry.json()).valid, true);

  const saved = await h.call('PUT', '/api/admin/settings-form/settings-form-demo', {
    token: admin.token,
    headers: { 'idempotency-key': 'settings-form-save-1' },
    body: {
      values: { mode: 'sandbox', timeout_ms: 12 },
      secrets: { api_key: SECRET_NEEDLE },
      expected_version: version,
    },
  });
  const savedText = await saved.text();
  assert.equal(saved.status, 200, savedText);
  const savedBody = JSON.parse(savedText);
  assert.match(savedBody.version, /^v1:[0-9a-f]{16}$/);

  const conflict = await h.call('PUT', '/api/admin/settings-form/settings-form-demo', {
    token: admin.token,
    headers: { 'idempotency-key': 'settings-form-save-stale' },
    body: {
      values: { mode: 'sandbox', timeout_ms: 13 },
      expected_version: version,
    },
  });
  assert.equal(conflict.status, 409);
  const conflictBody = await conflict.json();
  const conflictError = conflictBody.error ?? conflictBody;
  assert.equal(conflictError.code, 'conflict');
  assert.equal(conflictError.details.current_version, savedBody.version);
  assert.equal(Object.hasOwn(conflictError.details.values, 'api_key'), false);

  const after = await h.call('GET', '/api/admin/settings-form/settings-form-demo', { token: admin.token });
  const afterBody = await after.json();
  assert.equal(afterBody.secrets.api_key.set, true);
  assert.equal(afterBody.values.timeout_ms, 12);

  const auditRows = await h.kernel.store.all('SELECT action, details_json FROM audit_log');
  const settingsRows = await h.kernel.store.all('SELECT value_json FROM settings');
  const secretRows = await h.kernel.store.all('SELECT ciphertext FROM secrets');
  const dump = JSON.stringify({ auditRows, settingsRows, secretRows, afterBody, conflictBody });
  assert.equal(dump.includes(SECRET_NEEDLE), false);
  assert.ok(auditRows.some((row) => row.action === 'settings.form_saved'));

  const cleared = await h.call('PUT', '/api/admin/settings-form/settings-form-demo', {
    token: admin.token,
    headers: { 'idempotency-key': 'settings-form-clear-secret' },
    body: {
      values: { mode: 'sandbox', timeout_ms: 12 },
      secrets: { api_key: null },
      expected_version: afterBody.version,
    },
  });
  const clearedText = await cleared.text();
  assert.equal(cleared.status, 200, clearedText);
  const clearedForm = await (
    await h.call('GET', '/api/admin/settings-form/settings-form-demo', { token: admin.token })
  ).json();
  assert.equal(clearedForm.secrets.api_key.set, false);
});
