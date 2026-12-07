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

test('privacy.erasure_requested accepts valid payloads and validates email_hash', () => {
  const validate = validatorFor('privacy.erasure_requested');
  const hash = 'a'.repeat(64);
  assert.equal(validate({ request_id: 'req-1', customer_id: 'cust-1' }), true);
  assert.equal(validate({ request_id: 'req-1', customer_id: 'cust-1', email_hash: hash }), true);
  for (const bad of [
    { request_id: 'req-1' },
    { customer_id: 'cust-1' },
    { request_id: 'req-1', customer_id: 'cust-1', extra: true },
    { request_id: 1, customer_id: 'cust-1' },
    { request_id: 'req-1', customer_id: 2 },
    { request_id: '', customer_id: 'cust-1' },
    { request_id: 'req-1', customer_id: 'cust-1', email_hash: 'A'.repeat(64) },
    { request_id: 'req-1', customer_id: 'cust-1', email_hash: 'a'.repeat(63) },
    { request_id: 'req-1', customer_id: 'cust-1', email_hash: 'z'.repeat(64) },
    { request_id: 'req-1', customer_id: 'cust-1', email_hash: 123 },
  ]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});

test('privacy.erasure_completed accepts valid payloads and enforces manifest plugin name', () => {
  const validate = validatorFor('privacy.erasure_completed');
  assert.equal(validate({ request_id: 'req-1', plugin: 'customers' }), true);
  assert.equal(validate({ request_id: 'req-1', plugin: 'customer-accounts' }), true);
  for (const bad of [
    { request_id: 'req-1' },
    { plugin: 'customers' },
    { request_id: 'req-1', plugin: 'customers', extra: 1 },
    { request_id: 42, plugin: 'customers' },
    { request_id: 'req-1', plugin: 99 },
    { request_id: 'req-1', plugin: '' },
    { request_id: 'req-1', plugin: 'Customers' },
    { request_id: 'req-1', plugin: '1bad' },
    { request_id: 'req-1', plugin: 'bad_name' },
    { request_id: 'req-1', plugin: 'a'.repeat(64) },
  ]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});

test('customer.deletion_requested accepts valid payloads and validates requested_at and email_hash', () => {
  const validate = validatorFor('customer.deletion_requested');
  const hash = '0123456789abcdef'.repeat(4);
  assert.equal(validate({ customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00Z' }), true);
  assert.equal(validate({ customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00.123Z' }), true);
  assert.equal(validate({ customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00Z', email_hash: hash }), true);
  for (const bad of [
    { customer_id: 'cust-1' },
    { requested_at: '2026-12-07T12:00:00Z' },
    { customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00Z', extra: 1 },
    { customer_id: 1, requested_at: '2026-12-07T12:00:00Z' },
    { customer_id: 'cust-1', requested_at: 12345 },
    { customer_id: 'cust-1', requested_at: '2026-12-07' },
    { customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00Z', email_hash: 'G'.repeat(64) },
    { customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00Z', email_hash: 'abc' },
    { customer_id: 'cust-1', requested_at: '2026-12-07T12:00:00Z', email_hash: true },
  ]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});

test('order.shipped accepts order_id alone or full tracking fields and rejects empty or extra fields', () => {
  const validate = validatorFor('order.shipped');
  assert.equal(validate({ order_id: 'ord-1' }), true);
  assert.equal(
    validate({
      order_id: 'ord-1',
      fulfillment_id: 'ful-1',
      tracking_number: '1Z999AA10123456784',
      carrier: 'ups',
      tracking_url: 'https://track.example/1Z999AA10123456784',
    }),
    true,
  );
  for (const bad of [
    {},
    { fulfillment_id: 'ful-1' },
    { order_id: 'ord-1', extra: 'x' },
    { order_id: 123 },
    { order_id: 'ord-1', tracking_number: '' },
    { order_id: 'ord-1', carrier: 1 },
    { order_id: 'ord-1', tracking_url: '' },
  ]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});
