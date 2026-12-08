import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as validate from '../src/manifest/validate.mjs';

const { validateManifest } = validate;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(root, '../..');

function base(extra = {}) {
  return {
    manifest_version: 0,
    name: 'admin-ext',
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'example',
    sdk: '^0.4.0',
    capabilities: [],
    ...extra,
  };
}

function withScreen(extra = {}) {
  return base({
    screens: [
      {
        id: 'orders',
        attach_to: 'nav.sell',
        file: 'screens/orders.json',
        permission: 'orders:read',
        ...extra,
      },
    ],
  });
}

function withAdmin(extra = {}) {
  return base({
    admin: [
      {
        id: 'board',
        module: 'admin/board.mjs',
        attach_to: 'nav.sell',
        permission: 'orders:read',
        title_key: 'board.title',
        ...extra,
      },
    ],
  });
}

test('a screens entry without permission is refused', () => {
  const manifest = withScreen();
  delete manifest.screens[0].permission;
  const result = validateManifest(manifest);
  assert.equal(result.ok, false);
  const found = result.details.find(
    (item) =>
      (item.path === '/screens/0/permission' || item.path === '/screens/0') && item.message.includes('permission'),
  );
  assert.ok(found, result.errors.join('; '));
});

test('a plain string admin entry is refused', () => {
  const result = validateManifest(base({ admin: ['admin/board.mjs'] }));
  assert.equal(result.ok, false);
  assert.ok(
    result.details.some((item) => item.path.startsWith('/admin')),
    result.errors.join('; '),
  );
});

test('an unknown screens attach_to is a composition error', () => {
  const result = validateManifest(withScreen({ attach_to: 'nav.unknown' }));
  assert.equal(result.ok, false);
  const found = result.details.find((item) => item.path === '/screens/0/attach_to' && item.rule === 'composition');
  assert.ok(found, result.errors.join('; '));
});

test('an admin attach_to that does not accept modules is refused', () => {
  const result = validateManifest(withAdmin({ attach_to: 'row.actions' }));
  assert.equal(result.ok, false);
  const found = result.details.find((item) => item.path === '/admin/0/attach_to' && item.rule === 'composition');
  assert.ok(found, result.errors.join('; '));
});

test('ui_schema without settings_schema is refused', () => {
  const result = validateManifest(base({ ui_schema: 'ui.json' }));
  assert.equal(result.ok, false);
  const found = result.details.find((item) => item.path === '/ui_schema' && item.rule === 'composition');
  assert.ok(found, result.errors.join('; '));
});

test('checkSettingsSchemaFiles refuses a missing settings schema file', () => {
  assert.equal(typeof validate.checkSettingsSchemaFiles, 'function');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-settings-'));
  try {
    const manifest = base({
      settings: [{ key: 'api_url', type: 'string' }],
      settings_schema: 'settings.schema.json',
    });
    const problems = validate.checkSettingsSchemaFiles(manifest, dir);
    assert.ok(problems.some((line) => line.includes('does not exist')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkSettingsSchemaFiles refuses a property that is not a declared setting', () => {
  assert.equal(typeof validate.checkSettingsSchemaFiles, 'function');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-settings-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'settings.schema.json'),
      JSON.stringify({
        type: 'object',
        properties: { mystery: { type: 'string' } },
      }),
    );
    const manifest = base({
      settings: [{ key: 'api_url', type: 'string' }],
      settings_schema: 'settings.schema.json',
    });
    const problems = validate.checkSettingsSchemaFiles(manifest, dir);
    assert.ok(
      problems.some((line) => line.includes('mystery')),
      problems.join('; '),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkSettingsSchemaFiles refuses a type mismatch for a setting property', () => {
  assert.equal(typeof validate.checkSettingsSchemaFiles, 'function');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-settings-'));
  try {
    fs.writeFileSync(
      path.join(dir, 'settings.schema.json'),
      JSON.stringify({
        type: 'object',
        properties: { api_url: { type: 'number' } },
      }),
    );
    const manifest = base({
      settings: [{ key: 'api_url', type: 'string' }],
      settings_schema: 'settings.schema.json',
    });
    const problems = validate.checkSettingsSchemaFiles(manifest, dir);
    assert.ok(
      problems.some((line) => line.includes('api_url')),
      problems.join('; '),
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a setting of type json is accepted with any default under the byte cap', () => {
  const result = validateManifest(
    base({
      settings: [{ key: 'rules', type: 'json', default: { a: [1, true, 'x'] } }],
    }),
  );
  assert.equal(result.ok, true, result.errors.join('; '));
});

test('payment_origins.script accepts a https origin', () => {
  const result = validateManifest(base({ payment_origins: { script: ['https://js.example.test'] } }));
  assert.equal(result.ok, true, result.errors.join('; '));
});

test('payment_origins.script refuses http, paths, credentials and an eleventh entry', () => {
  for (const bad of ['http://x.test', 'https://x.test/path', 'https://u:p@1.2.3.4']) {
    const result = validateManifest(base({ payment_origins: { script: [bad] } }));
    assert.equal(result.ok, false, `expected refusal for ${bad}`);
  }
  const eleven = Array.from({ length: 11 }, (_, i) => `https://cdn${i}.example.test`);
  const result = validateManifest(base({ payment_origins: { script: eleven } }));
  assert.equal(result.ok, false);
});

test('a manifest without the new fields still validates', () => {
  const result = validateManifest(base());
  assert.equal(result.ok, true, result.errors.join('; '));
});

test('every plugin manifest under plugins validates with zero errors', () => {
  const pluginsDir = path.join(monorepoRoot, 'plugins');
  const names = fs
    .readdirSync(pluginsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(names.length >= 1);
  for (const name of names) {
    const file = path.join(pluginsDir, name, 'plugin.json');
    if (!fs.existsSync(file)) continue;
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const result = validateManifest(manifest);
    assert.equal(result.ok, true, `${name}: ${result.errors.join('; ')}`);
  }
});
