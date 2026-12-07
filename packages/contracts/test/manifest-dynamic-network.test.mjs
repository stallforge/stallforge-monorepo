import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { validateManifest } from '../src/manifest/validate.mjs';

const schema = JSON.parse(fs.readFileSync(new URL('../schemas/plugin-manifest.schema.json', import.meta.url), 'utf8'));

function manifest(capabilities, extra = {}) {
  return {
    manifest_version: 0,
    name: 'hooks',
    version: '0.1.0',
    license: 'Apache-2.0',
    type: 'example',
    sdk: '^0.4.0',
    capabilities,
    ...extra,
  };
}

test('network:fetch_dynamic is a known capability', () => {
  assert.ok(schema.properties.capabilities.items.enum.includes('network:fetch_dynamic'));
});

test('a dynamic plugin with network:fetch passes without a network section', () => {
  const result = validateManifest(manifest(['network:fetch', 'network:fetch_dynamic']));
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.ok(result.manifest.capabilities.includes('network:fetch_dynamic'));
});

test('a dynamic plugin may also declare static domains', () => {
  const result = validateManifest(
    manifest(['network:fetch', 'network:fetch_dynamic'], { network: { domains: ['api.example.test'] } }),
  );
  assert.equal(result.ok, true, result.errors.join('; '));
});

test('network:fetch_dynamic without network:fetch is a composition error', () => {
  const result = validateManifest(manifest(['network:fetch_dynamic']));
  assert.equal(result.ok, false);
  const found = result.details.find((item) => item.path === '/capabilities' && item.rule === 'composition');
  assert.ok(found, result.errors.join('; '));
  assert.match(found.message, /network:fetch_dynamic requires network:fetch/);
});
