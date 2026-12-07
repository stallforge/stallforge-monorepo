import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';

const Ajv2020 = AjvModule.default ?? AjvModule;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'event-catalog.json'), 'utf8'));

function validatorFor(name) {
  const entry = catalog.events.find((event) => event.name === name);
  assert.ok(entry, `catalog entry ${name} must exist`);
  assert.equal(entry.slot, null, `${name} slot must be null`);
  assert.equal(entry.status, 'experimental', `${name} status must be experimental`);
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  return ajv.compile(entry.payload_schema);
}

test('cache.purge_requested takes route tags and the source event and nothing else', () => {
  const validate = validatorFor('cache.purge_requested');
  assert.equal(validate({ tags: ['catalog:listStoreProducts'], source_event: 'catalog.product_changed' }), true);
  assert.equal(validate({ tags: Array.from({ length: 50 }, (_, i) => `plug:route${i}`), source_event: 'a.b' }), true);
  for (const bad of [
    { tags: ['catalog:list'] },
    { source_event: 'a.b' },
    { tags: [], source_event: 'a.b' },
    { tags: Array.from({ length: 51 }, (_, i) => `plug:route${i}`), source_event: 'a.b' },
    { tags: ['ab'], source_event: 'a.b' },
    { tags: ['x'.repeat(121)], source_event: 'a.b' },
    { tags: [1], source_event: 'a.b' },
    { tags: ['catalog:list'], source_event: '' },
    { tags: ['catalog:list'], source_event: 'a.b', extra: true },
  ]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});

test('housekeeping.run carries only the time of the run', () => {
  const validate = validatorFor('housekeeping.run');
  assert.equal(validate({ at: '2026-12-07T12:00:00.000Z' }), true);
  for (const bad of [{}, { at: '' }, { at: 'x'.repeat(41) }, { at: 5 }, { at: '2026-12-07T12:00:00.000Z', extra: 1 }]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});
