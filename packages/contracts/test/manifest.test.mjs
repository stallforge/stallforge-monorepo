import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { MALFORMED } from '../fixtures/malformed.mjs';
import {
  MANIFEST_SCHEMA,
  normalizeManifest,
  validateManifest,
  validateManifestText,
} from '../src/manifest/validate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins', name, 'plugin.json'), 'utf8'));

for (const name of ['hello', 'postgres', 'kitchen-sink']) {
  test(`the ${name} manifest is valid`, () => {
    const result = validateManifest(fixture(name));
    assert.equal(result.ok, true, result.errors.join('; '));
    assert.ok(result.manifest);
  });
}

test('the same text validates through validateManifestText', () => {
  const text = fs.readFileSync(path.join(root, 'fixtures/plugins/hello/plugin.json'), 'utf8');
  assert.equal(validateManifestText(text).ok, true);
});

test('text that is not JSON gives a readable error', () => {
  const result = validateManifestText('{ "name": ');
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /^\(manifest\): not valid JSON/);
});

test('input that is not an object is refused', () => {
  for (const value of [null, [], 'text', 5]) {
    const result = validateManifest(value);
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /^\(manifest\): must be of type object/);
  }
});

assert.ok(MALFORMED.length >= 28, `only ${MALFORMED.length} malformed cases`);
for (const item of MALFORMED) {
  test(`malformed manifest "${item.id}" is rejected with a readable error`, () => {
    const manifest = fixture(item.base);
    item.mutate(manifest);
    const result = validateManifest(manifest);
    assert.equal(result.ok, false, 'the manifest should be rejected');
    const found = result.errors.find((error) => error.startsWith(`${item.path}:`) && error.includes(item.snippet));
    assert.ok(
      found,
      `expected an error at ${item.path} containing "${item.snippet}"; got: ${result.errors.join(' | ')}`,
    );
  });
}

test('every malformed case starts from a manifest that is valid before the change', () => {
  for (const name of new Set(MALFORMED.map((item) => item.base)))
    assert.equal(validateManifest(fixture(name)).ok, true, name);
});

test('normalizeManifest fills empty defaults and does not change its input', () => {
  const input = fixture('hello');
  const before = JSON.stringify(input);
  const normalized = normalizeManifest(input);
  assert.equal(JSON.stringify(input), before);
  assert.deepEqual(normalized.slots, []);
  assert.deepEqual(normalized.tables, []);
  assert.deepEqual(normalized.network, { domains: [] });
  assert.deepEqual(normalized.events, { subscribes: ['ping'], emits: ['pong'] });
  assert.deepEqual(normalized.states, {});
});

test('the schema asks for the required fields and nothing else', () => {
  assert.deepEqual([...MANIFEST_SCHEMA.required].sort(), [
    'capabilities',
    'license',
    'manifest_version',
    'name',
    'sdk',
    'type',
    'version',
  ]);
  assert.equal(MANIFEST_SCHEMA.additionalProperties, false);
});

test('the type declaration lists the same top-level fields as the schema', () => {
  const source = fs.readFileSync(path.join(root, 'types/manifest.d.ts'), 'utf8');
  const block = source.slice(source.indexOf('export interface PluginManifest {'));
  const body = block.slice(0, block.indexOf('\n}'));
  const declared = [...body.matchAll(/^ {2}readonly ([a-z_]+)\??:/gm)].map((match) => match[1]).sort();
  assert.deepEqual(declared, Object.keys(MANIFEST_SCHEMA.properties).sort());
});

test('a secret setting is declared as type secret, has no default, and the schema refuses a default or values on it', () => {
  const manifest = fixture('kitchen-sink');
  const secrets = manifest.settings.filter((setting) => setting.type === 'secret');
  assert.ok(secrets.length >= 1);
  for (const setting of secrets) assert.equal('default' in setting, false);
  for (const extra of [{ default: 'abc' }, { values: ['a'] }]) {
    const changed = structuredClone(manifest);
    Object.assign(changed.settings[0], extra);
    const result = validateManifest(changed);
    assert.equal(result.ok, false, JSON.stringify(extra));
    assert.ok(
      result.errors.some((error) => error.startsWith('/settings/0/') && error.includes('not allowed')),
      result.errors.join(' | '),
    );
  }
});

test('a plugin table never declares the host columns, and the validator refuses them', () => {
  const manifest = fixture('kitchen-sink');
  const reserved = ['id', 'tenant_id', 'store_id', 'version', 'created_at', 'updated_at'];
  for (const table of manifest.tables)
    for (const column of table.columns) assert.ok(!reserved.includes(column.name), column.name);
  for (const name of reserved) {
    const changed = structuredClone(manifest);
    changed.tables[0].columns[0].name = name;
    const result = validateManifest(changed);
    assert.equal(result.ok, false, name);
    assert.ok(
      result.errors.some((error) => error.startsWith('/tables/0/columns/0/name:') && error.includes('reserved')),
      name,
    );
  }
});

test('numbers:use is a valid capability and an unknown capability is still refused', () => {
  const base = fixture('hello');
  const withNumbers = { ...base, capabilities: [...base.capabilities, 'numbers:use'] };
  const ok = validateManifest(withNumbers);
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.ok(ok.manifest.capabilities.includes('numbers:use'));
  const refused = validateManifest({ ...base, capabilities: [...base.capabilities, 'numbers:everything'] });
  assert.equal(refused.ok, false);
  assert.ok(refused.errors.some((error) => error.includes('/capabilities')));
});

test('network.integer_amount_host must name one declared domain and is kept by normalization', () => {
  const base = { ...fixture('hello'), capabilities: [...fixture('hello').capabilities, 'network:fetch'] };
  const network = { domains: ['api.example.test', 'other.example.test'] };
  const ok = validateManifest({ ...base, network: { ...network, integer_amount_host: 'api.example.test' } });
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.equal(ok.manifest.network.integer_amount_host, 'api.example.test');
  const plain = validateManifest({ ...base, network });
  assert.equal(plain.ok, true, plain.errors.join('; '));
  assert.equal('integer_amount_host' in plain.manifest.network, false);
  const undeclared = validateManifest({ ...base, network: { ...network, integer_amount_host: 'third.example.test' } });
  assert.equal(undeclared.ok, false);
  assert.ok(undeclared.details.some((d) => d.path === '/network/integer_amount_host' && d.rule === 'reference'));
  for (const bad of [['api.example.test'], 'API.EXAMPLE.TEST', '']) {
    const refused = validateManifest({ ...base, network: { ...network, integer_amount_host: bad } });
    assert.equal(refused.ok, false, JSON.stringify(bad));
  }
});

test('inbound:use is a valid capability and a look-alike is refused', () => {
  const base = fixture('hello');
  const ok = validateManifest({ ...base, capabilities: [...base.capabilities, 'inbound:use'] });
  assert.equal(ok.ok, true, ok.errors.join('; '));
  assert.ok(ok.manifest.capabilities.includes('inbound:use'));
  const refused = validateManifest({ ...base, capabilities: [...base.capabilities, 'inbound:all'] });
  assert.equal(refused.ok, false);
  assert.ok(refused.errors.some((error) => error.includes('/capabilities')));
});
