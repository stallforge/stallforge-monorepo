import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';

const Ajv2020 = AjvModule.default ?? AjvModule;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const codes = readJson('error-codes.json');
const catalog = readJson('event-catalog.json');
const schema = readJson('schemas/data-api.schema.json');

test('error codes are unique snake_case words with an http status and a meaning', () => {
  const names = codes.codes.map((entry) => entry.code);
  assert.equal(new Set(names).size, names.length);
  for (const entry of codes.codes) {
    assert.match(entry.code, /^[a-z][a-z0-9_]{0,60}$/);
    assert.ok(Number.isInteger(entry.status) && entry.status >= 400 && entry.status <= 599, entry.code);
    assert.ok(['common', 'data', 'idempotency', 'host', 'money', 'payment'].includes(entry.category), entry.code);
    assert.ok(entry.meaning.length > 10, entry.code);
  }
});

test('the codes every spec and the payment contract name are in the list', () => {
  const names = new Set(codes.codes.map((entry) => entry.code));
  for (const needed of [
    'bad_input',
    'not_found',
    'conflict',
    'version_conflict',
    'precondition_failed',
    'idempotency_key_reuse',
    'idempotency_in_flight',
    'idempotency_key_missing',
    'capability_denied',
    'not_plain',
    'secret_not_readable',
    'refund_rejected',
    'not_configured',
    'amount_out_of_range',
    'unknown_currency',
    'slot_conflict',
    'dispose_timeout',
  ])
    assert.ok(names.has(needed), needed);
});

test('the type declaration lists exactly the codes in the list', () => {
  const source = fs.readFileSync(path.join(root, 'types/data-api.d.ts'), 'utf8');
  const block = source.slice(
    source.indexOf('export type ErrorCode ='),
    source.indexOf(';', source.indexOf('export type ErrorCode =')),
  );
  const declared = [...block.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]).sort();
  assert.deepEqual(declared, codes.codes.map((entry) => entry.code).sort());
});

test('the error envelope schema accepts a listed code, a message and details and nothing else', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  ajv.addSchema(schema);
  const envelope = ajv.getSchema('urn:data-api:0#/$defs/error_envelope');
  assert.equal(
    envelope({
      error: { code: 'not_found', message: 'row 1 was not found', details: { table: 'x' }, request_id: 'r1' },
    }),
    true,
  );
  assert.equal(envelope({ error: { code: 'not_found', message: 'm', details: null } }), true);
  for (const entry of codes.codes)
    assert.equal(envelope({ error: { code: entry.code, message: 'm' } }), true, entry.code);
  for (const bad of [
    {},
    { error: { message: 'm' } },
    { error: { code: 'Not Found', message: 'm' } },
    { error: { code: 'made_up_code', message: 'm' } },
    { error: { code: 'not_found', message: 'm', extra: 1 } },
    { code: 'not_found' },
  ]) {
    assert.equal(envelope(bad), false, JSON.stringify(bad));
  }
});

test('the code list inside the envelope schema equals the closed list in error-codes.json', () => {
  const listed = schema.$defs.error_envelope.properties.error.properties.code.enum;
  assert.deepEqual([...listed].sort(), codes.codes.map((entry) => entry.code).sort());
});

test('event names are unique, follow the manifest event pattern and have a compiling payload schema', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  const names = catalog.events.map((event) => event.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes('payment.status_changed'));
  for (const event of catalog.events) {
    assert.match(event.name, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){0,4}$/);
    assert.equal(event.status, 'experimental');
    assert.doesNotThrow(() => ajv.compile(event.payload_schema), event.name);
  }
});

test('payment.status_changed payloads: valid ones pass and extra or unknown values fail', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  const validate = ajv.compile(catalog.events.find((event) => event.name === 'payment.status_changed').payload_schema);
  assert.equal(validate({ session_id: 's1', status: 'captured' }), true);
  for (const bad of [
    { session_id: 's1' },
    { session_id: 's1', status: 'paid' },
    { session_id: 's1', status: 'captured', extra: 1 },
    { session_id: 5, status: 'captured' },
  ]) {
    assert.equal(validate(bad), false, JSON.stringify(bad));
  }
});

test('payment.refunded: an amount above the bigint limit is refused by the payload schema', () => {
  const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
  const validate = ajv.compile(catalog.events.find((event) => event.name === 'payment.refunded').payload_schema);
  const payload = (amount) => ({ session_id: 's1', refund_key: 'k1', amount });
  assert.equal(validate(payload('9223372036854775807')), true);
  assert.equal(validate(payload('0')), true);
  for (const bad of ['9223372036854775808', '9999999999999999999', '01', '-1', 5])
    assert.equal(validate(payload(bad)), false, String(bad));
});

test('every error code the payment slot contract names is in the list', () => {
  const spec = fs.readFileSync(path.join(root, 'specs/slot-payment.md'), 'utf8');
  const names = new Set(codes.codes.map((entry) => entry.code));
  for (const [, code] of spec
    .matchAll(/error code `([a-z_]+)`|fails with `([a-z_]+)`/g)
    .map((m) => [m[0], m[1] ?? m[2]])) {
    assert.ok(names.has(code), code);
  }
});
