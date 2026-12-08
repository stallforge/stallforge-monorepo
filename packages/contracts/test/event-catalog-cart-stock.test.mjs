import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';

const Ajv2020 = AjvModule.default ?? AjvModule;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(fs.readFileSync(path.join(root, 'event-catalog.json'), 'utf8'));

function schemaOf(name) {
  const entry = catalog.events.find((item) => item.name === name);
  assert.ok(entry, `missing catalog entry ${name}`);
  return entry.payload_schema;
}

function compile(schema) {
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  return ajv.compile(schema);
}

test('cart.updated accepts a valid payload and refuses email, missing has_email and unknown change', () => {
  const validate = compile(schemaOf('cart.updated'));
  assert.equal(validate({ cart_id: 'c1', change: 'lines', has_email: true }), true);
  assert.equal(validate({ cart_id: 'c1', change: 'created', has_email: false, customer_id: 'cu1' }), true);
  assert.equal(validate({ cart_id: 'c1', change: 'lines', has_email: true, email: 'a@b.c' }), false);
  assert.equal(validate({ cart_id: 'c1', change: 'lines' }), false);
  assert.equal(validate({ cart_id: 'c1', change: 'unknown', has_email: false }), false);
});

test('stock.low accepts a valid payload and refuses a negative threshold or non-integer available', () => {
  const validate = compile(schemaOf('stock.low'));
  assert.equal(validate({ variant_id: 'v1', available: 4, threshold: 5 }), true);
  assert.equal(validate({ variant_id: 'v1', available: -2, threshold: 0 }), true);
  assert.equal(validate({ variant_id: 'v1', available: 4, threshold: -1 }), false);
  assert.equal(validate({ variant_id: 'v1', available: 4.5, threshold: 5 }), false);
});
