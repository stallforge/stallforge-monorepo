import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCoreForm } from '../../src/admin-api/settings/core-schema.mjs';
import { synthesizeSchema } from '../../src/admin-api/settings/synthesize.mjs';
import { CORE_SETTINGS } from '../../src/settings/declared.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const monorepoRoot = path.resolve(here, '../../../..');

test('synthesizeSchema matches the razorpay snapshot', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(monorepoRoot, 'plugins/payment-razorpay/plugin.json'), 'utf8'));
  const actual = synthesizeSchema(manifest.settings, { owner: manifest.name });
  const expected = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/razorpay-synthesized.json'), 'utf8'));
  assert.deepEqual(actual, expected);
});

test('core form includes store.time_zone with form true and label_key', () => {
  const entry = CORE_SETTINGS.find((item) => item.key === 'store.time_zone');
  assert.equal(entry.form, true);
  assert.equal(entry.label_key, 'core.settings.store.time_zone.label');
  const core = buildCoreForm();
  assert.equal(core.source, 'core');
  assert.equal(core.schema.properties['store.time_zone'].type, 'string');
  assert.equal(core.ui_schema['store.time_zone']['ui:widget'], 'text');
});

test('json settings synthesize to a permissive oneOf schema', () => {
  const { schema, ui_schema } = synthesizeSchema([{ key: 'rules', type: 'json' }], { owner: 'demo' });
  assert.ok(Array.isArray(schema.properties.rules.oneOf));
  assert.equal(ui_schema.rules['ui:widget'], 'json');
});
