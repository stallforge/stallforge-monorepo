import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';
import { negotiateVersion, summarizeBulk } from '../src/api/conventions.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const ajv = new Ajv2020({ strict: true, allErrors: true, $data: false });
ajv.addSchema(readJson('schemas/data-api.schema.json'));
ajv.addSchema(readJson('schemas/api-conventions.schema.json'));
const get = (name) => ajv.getSchema(`urn:api-conventions:0#/$defs/${name}`);
const SUNSET = 'Sun, 06 Nov 2033 08:49:37 GMT';

test('without the header the newest supported version is served and the header is repeated', () => {
  const result = negotiateVersion(undefined, { supported: [0, 1, 2] });
  assert.equal(result.ok, true);
  assert.equal(result.version, 2);
  assert.deepEqual(result.headers, { 'Api-Version': '2' });
  assert.equal(negotiateVersion('1', { supported: [0, 1, 2] }).version, 1);
});

test('an unsupported or malformed version is refused with bad_input and the supported list', () => {
  for (const value of ['3', 'abc', '01', '-1', '1.5', ' 1', '', 1, 0n]) {
    const result = negotiateVersion(value, { supported: [2, 0, 1] });
    assert.equal(result.ok, false, String(value));
    assert.equal(result.status, 400);
    assert.equal(result.code, 'bad_input');
    assert.deepEqual(result.details.supported, [0, 1, 2]);
  }
});

test('a deprecated version is served with Deprecation and Sunset headers, and a bad setup is refused', () => {
  const options = { supported: [0, 1], deprecated: { 0: SUNSET } };
  assert.deepEqual(negotiateVersion('0', options).headers, { 'Api-Version': '0', Deprecation: 'true', Sunset: SUNSET });
  assert.deepEqual(negotiateVersion('1', options).headers, { 'Api-Version': '1' });
  assert.throws(() => negotiateVersion('0', { supported: [0], deprecated: { 0: '2033-11-06' } }), TypeError);
  assert.throws(() => negotiateVersion('0', { supported: [0], deprecated: { 5: SUNSET } }), TypeError);
  assert.throws(() => negotiateVersion('0', { supported: [] }), TypeError);
});

test('schema: version and sunset values', () => {
  assert.equal(get('api_version')('0'), true);
  assert.equal(get('api_version')('12'), true);
  for (const bad of ['01', '-1', 'x', 1]) assert.equal(get('api_version')(bad), false, String(bad));
  assert.equal(get('sunset_date')(SUNSET), true);
  for (const bad of [
    '2033-11-06',
    'Sun, 6 Nov 2033 08:49:37 GMT',
    'Sun, 06 Nov 2033 08:49:37 UTC',
    'Fri, 32 Nov 2033 08:49:37 GMT',
  ]) {
    assert.equal(get('sunset_date')(bad), false, bad);
  }
});

test('schema: the bulk request has 1 to 50 operations of three kinds and an optional atomic flag', () => {
  const valid = {
    operations: [
      { op: 'create', body: { a: 1 } },
      { op: 'update', id: 'x1', body: { a: 2 } },
      { op: 'delete', id: 'x1' },
    ],
    atomic: false,
  };
  assert.equal(get('bulk_request')(valid), true);
  assert.equal(get('bulk_request')({ operations: [{ op: 'delete', id: 'x1' }] }), true);
  const fifty = { operations: Array.from({ length: 50 }, () => ({ op: 'delete', id: 'x' })) };
  assert.equal(get('bulk_request')(fifty), true);
  fifty.operations.push({ op: 'delete', id: 'x' });
  assert.equal(get('bulk_request')(fifty), false);
  for (const bad of [
    { operations: [] },
    { operations: [{ op: 'upsert', id: 'x', body: {} }] },
    { operations: [{ op: 'update', body: {} }] },
    { operations: [{ op: 'delete', id: 'x', body: {} }] },
    { operations: [{ op: 'create', body: {}, id: 'x' }] },
    { operations: [{ op: 'delete', id: 'x' }], atomic: 'yes' },
    { operations: [{ op: 'delete', id: 'x' }], extra: 1 },
    {},
  ])
    assert.equal(get('bulk_request')(bad), false, JSON.stringify(bad));
});

test('atomic bulk (the default): all succeed gives 200 with one result each, in order', () => {
  const request = {
    operations: [
      { op: 'create', body: {} },
      { op: 'delete', id: 'a' },
    ],
  };
  const result = summarizeBulk(request, [{ status: 201, body: { id: 'n1' } }, { status: 200 }]);
  assert.equal(result.http_status, 200);
  assert.equal(result.applied, true);
  assert.deepEqual(result.body.results, [
    { index: 0, status: 201, body: { id: 'n1' } },
    { index: 1, status: 200 },
  ]);
  assert.equal(get('bulk_response')(result.body), true);
});

test('atomic bulk: one failure applies nothing, answers with that status and an envelope that names the index', () => {
  const request = {
    operations: [
      { op: 'create', body: {} },
      { op: 'delete', id: 'a' },
      { op: 'delete', id: 'b' },
    ],
  };
  const error = { code: 'not_found', message: 'row b was not found', details: { table: 't' } };
  const result = summarizeBulk(request, [{ status: 201, body: {} }, { status: 200 }, { status: 404, error }]);
  assert.equal(result.http_status, 404);
  assert.equal(result.applied, false);
  assert.equal('results' in result.body, false);
  assert.deepEqual(result.body.error.details, { table: 't', index: 2 });
  const envelope = ajv.getSchema('urn:data-api:0#/$defs/error_envelope');
  assert.equal(envelope(result.body), true);
});

test('non-atomic bulk: independent operations, 207 with a summary when some failed, 200 when none', () => {
  const request = {
    atomic: false,
    operations: [
      { op: 'create', body: {} },
      { op: 'delete', id: 'a' },
      { op: 'create', body: {} },
    ],
  };
  const error = { code: 'conflict', message: 'a unique key already exists' };
  const partial = summarizeBulk(request, [
    { status: 201, body: {} },
    { status: 409, error },
    { status: 201, body: {} },
  ]);
  assert.equal(partial.http_status, 207);
  assert.equal(partial.applied, true);
  assert.deepEqual(partial.body.summary, { succeeded: 2, failed: 1 });
  assert.deepEqual(partial.body.results[1], { index: 1, status: 409, error });
  assert.equal('body' in partial.body.results[1], false);
  assert.equal(get('bulk_response')(partial.body), true);
  const clean = summarizeBulk(request, [{ status: 201 }, { status: 200 }, { status: 201 }]);
  assert.equal(clean.http_status, 200);
  assert.deepEqual(clean.body.summary, { succeeded: 3, failed: 0 });
});

test('the response schema needs an error on a failed item and only accepts codes from the closed list', () => {
  const item = (extra) => ({ results: [{ index: 0, status: 409, ...extra }] });
  assert.equal(get('bulk_response')(item({ error: { code: 'conflict', message: 'm' } })), true);
  assert.equal(get('bulk_response')(item({})), false);
  assert.equal(get('bulk_response')(item({ error: { code: 'made_up_code', message: 'm' } })), false);
});

test('an outcome list of the wrong length, or a failure with no error, is refused', () => {
  const request = { operations: [{ op: 'delete', id: 'a' }] };
  assert.throws(() => summarizeBulk(request, []), TypeError);
  assert.throws(() => summarizeBulk(request, [{ status: 404 }]), TypeError);
});

test('the spec names the header, the deprecation headers, the size limit and both partial-failure rules', () => {
  const spec = fs.readFileSync(path.join(root, 'specs/api-conventions.md'), 'utf8');
  for (const needle of [
    '`Api-Version`',
    '`Deprecation: true`',
    '`Sunset`',
    '1 to 50',
    'atomic true',
    'atomic false',
    'HTTP 207',
    '`details.index`',
  ]) {
    assert.ok(spec.includes(needle), needle);
  }
});
