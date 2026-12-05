import assert from 'node:assert/strict';
import test from 'node:test';
import { defineRoute } from '../../src/http/route.mjs';
import { createValidator, validatorStats } from '../../src/validate/validator.mjs';
import { makeLayer } from '../http/helpers.mjs';

test('the same schema content compiles once and hits the cache; coerce and strict stay distinct', () => {
  const before = validatorStats();
  const a = createValidator();
  const b = createValidator();
  const schema = { type: 'object', additionalProperties: false, properties: { n: { type: 'integer' } } };
  const reordered = { properties: { n: { type: 'integer' } }, type: 'object', additionalProperties: false };
  a.compile(schema, { where: 'a' });
  b.compile(reordered, { where: 'b' });
  a.compile(schema, { coerce: true, where: 'c' });
  const after = validatorStats();
  assert.equal(after.compiles - before.compiles, 2);
  assert.equal(after.hits - before.hits, 1);
});

test('a second route layer with the same routes causes zero recompiles', () => {
  const route = defineRoute({
    method: 'GET',
    path: '/cached',
    stages: ['system'],
    policy: { public: true, reason: 'health: cache probe' },
    schema: {
      query: {
        type: 'object',
        additionalProperties: false,
        properties: { q: { type: 'string' } },
      },
    },
    handler: async () => ({ body: { ok: true } }),
  });
  const before = validatorStats();
  makeLayer([route]);
  const mid = validatorStats();
  makeLayer([route]);
  const after = validatorStats();
  assert.ok(mid.compiles > before.compiles);
  assert.equal(after.compiles, mid.compiles);
  assert.ok(after.hits > mid.hits);
});
