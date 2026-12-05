import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORMATS } from '../../src/validate/formats.mjs';
import { assertSafeSchema } from '../../src/validate/schema-safety.mjs';
import { createValidator } from '../../src/validate/validator.mjs';

test('own formats accept and refuse samples', () => {
  assert.equal(FORMATS.date('2020-02-29'), true);
  assert.equal(FORMATS.date('2019-02-29'), false);
  assert.equal(FORMATS.date('2020-13-01'), false);
  assert.equal(FORMATS['date-time']('2020-02-29T12:00:00Z'), true);
  assert.equal(FORMATS['date-time']('2020-02-30T12:00:00Z'), false);
  assert.equal(FORMATS.uuid('550e8400-e29b-41d4-a716-446655440000'), true);
  assert.equal(FORMATS.uuid('not-a-uuid'), false);
  assert.equal(FORMATS.email('a@b.co'), true);
  assert.equal(FORMATS.email('a..b@c.co'), false);
  assert.equal(FORMATS.uri('https://example.com/x'), true);
  assert.equal(FORMATS.uri('notauri'), false);
  assert.equal(FORMATS.ipv4('1.2.3.4'), true);
  assert.equal(FORMATS.ipv4('1.2.3'), false);
  assert.equal(FORMATS.ipv6('::1'), true);
  assert.equal(FORMATS.ipv6('::1%eth0'), false);
});

test('strict mode, OpenAPI keywords and coercion', () => {
  const v = createValidator();
  assert.throws(
    () => v.compile({ type: 'object', additionalProperties: false, properties: {}, weirdKeyword: true }),
    /strict|unknown/i,
  );
  assert.throws(
    () =>
      v.compile({
        type: 'object',
        additionalProperties: false,
        properties: { x: { type: 'string', format: 'not-a-real-format' } },
      }),
    /format|strict/i,
  );
  const openapi = v.compile({
    type: 'object',
    additionalProperties: false,
    properties: {
      x: { type: 'string', example: 'hi', xml: {}, externalDocs: {}, discriminator: { propertyName: 'x' } },
    },
  });
  assert.equal(openapi({ x: 'a' }).ok, true);
  const coerce = v.compile(
    { type: 'object', additionalProperties: false, properties: { n: { type: 'integer' } }, required: ['n'] },
    { coerce: true },
  );
  const raw = { n: '3' };
  const out = coerce(raw);
  assert.deepEqual([out.ok, out.value.n, raw.n], [true, 3, '3']);
});

test('assertSafeSchema refuses hostile shapes', () => {
  assert.throws(() => assertSafeSchema({ $data: '/a' }), /\$data/);
  assert.throws(() => assertSafeSchema({ $id: 'http://x' }), /\$id/);
  assert.throws(() => assertSafeSchema({ pattern: 'a+' }), /maxLength/);
  assert.throws(() => assertSafeSchema({ pattern: '(a+)+', maxLength: 10 }), /nested quantifiers|too long/);
  assert.throws(() => assertSafeSchema({ $ref: 'http://evil' }), /local \$ref/);
  assertSafeSchema({
    type: 'object',
    additionalProperties: false,
    properties: { a: { type: 'string', pattern: '^[a-z]+$', maxLength: 20 } },
  });
});
