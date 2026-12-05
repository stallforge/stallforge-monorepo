import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { restrictToStages } from '../../src/kernel/stage-routes.mjs';
import { call, makeLayer } from './helpers.mjs';

const base = {
  method: 'POST',
  stages: STAGES,
  policy: { public: true, reason: 'webhook: test route for body modes' },
  idempotency: 'none',
};
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

test('raw keeps every byte of any content type, json takes any json value, and the default still refuses a body without a schema', async () => {
  const { layer } = makeLayer([
    defineRoute({
      ...base,
      path: '/t/raw',
      bodyMode: 'raw',
      handler: async (ctx) => ({ body: { len: ctx.rawBody.length, sha: sha(ctx.rawBody), parsed: ctx.body ?? null } }),
    }),
    defineRoute({
      ...base,
      path: '/t/json',
      bodyMode: 'json',
      handler: async (ctx) => ({ body: { got: ctx.body ?? null, raw: ctx.rawBody } }),
    }),
    defineRoute({ ...base, path: '/t/plain', handler: async (ctx) => ({ body: { got: ctx.body ?? null } }) }),
  ]);
  const bytes = crypto.randomBytes(5000);
  const raw = await call(layer, 'POST', '/t/raw', {
    rawBody: bytes,
    headers: { 'content-type': 'application/octet-stream' },
  });
  assert.deepEqual(raw.json, { len: 5000, sha: sha(bytes), parsed: null });
  const empty = await call(layer, 'POST', '/t/raw', {});
  assert.equal(empty.json.len, 0);
  for (const value of [[1, { a: 2 }], [], { a: { b: [] } }])
    assert.deepEqual((await call(layer, 'POST', '/t/json', { body: value })).json, { got: value, raw: null });
  assert.equal(
    (await call(layer, 'POST', '/t/json', { rawBody: '{bad', headers: { 'content-type': 'application/json' } })).status,
    400,
  );
  assert.equal(
    (
      await call(layer, 'POST', '/t/json', {
        rawBody: '{"__proto__":{"x":1}}',
        headers: { 'content-type': 'application/json' },
      })
    ).status,
    400,
  );
  assert.equal((await call(layer, 'POST', '/t/plain', { body: { a: 1 } })).status, 400);
  assert.equal((await call(layer, 'POST', '/t/plain', {})).status, 200);
});

test('a raw body over the route cap is refused, and bodyMode survives the stage restriction', async () => {
  const route = defineRoute({
    ...base,
    path: '/t/small',
    bodyMode: 'raw',
    maxBodyBytes: 100,
    handler: async (ctx) => ({ body: { len: ctx.rawBody.length } }),
  });
  const { layer } = makeLayer([route]);
  assert.equal((await call(layer, 'POST', '/t/small', { rawBody: Buffer.alloc(101) })).status, 413);
  assert.equal((await call(layer, 'POST', '/t/small', { rawBody: Buffer.alloc(100) })).status, 200);
  assert.equal(restrictToStages(route).bodyMode, 'raw');
  assert.throws(() => defineRoute({ ...base, path: '/t/x', bodyMode: 'wide', handler: async () => {} }), TypeError);
  assert.throws(
    () =>
      defineRoute({
        ...base,
        path: '/t/y',
        bodyMode: 'raw',
        schema: { body: { type: 'object', additionalProperties: false, properties: {} } },
        handler: async () => {},
      }),
    TypeError,
  );
});
