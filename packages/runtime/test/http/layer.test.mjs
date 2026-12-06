import assert from 'node:assert/strict';
import { ReadableStream } from 'node:stream/web';
import { test } from 'node:test';
import errorCodes from '#contracts/error-codes.json' with { type: 'json' };
import { defaultAuthorize } from '../../src/http/access.mjs';
import { canonicalBodyHash } from '../../src/http/body.mjs';
import { ERROR_STATUS, HttpError, isListedCode } from '../../src/http/errors.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { as, call, makeLayer } from './helpers.mjs';

const nameBody = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: { name: { type: 'string', maxLength: 20 }, when: { type: 'string', format: 'date-time' } },
};
const pageQuery = {
  type: 'object',
  additionalProperties: false,
  properties: { page: { type: 'integer', minimum: 1 } },
};
const route = (o) =>
  defineRoute({
    method: 'POST',
    path: '/t/echo/:id',
    stages: STAGES,
    policy: { authenticated: true },
    idempotency: 'none',
    handler: async (ctx) => ({ body: { page: ctx.query.page ?? null, name: ctx.body?.name ?? null } }),
    ...o,
  });
const json = { 'content-type': 'application/json' };

test('input matrix: every bad input is bad_input with a rule and a request id', async () => {
  const { layer } = makeLayer([route({ schema: { body: nameBody, query: pageQuery } })]);
  const cases = [
    ['/t/echo/a', {}, /JSON body is required/, null],
    ['/t/echo/a', { rawBody: '{bad', headers: json }, /not valid UTF-8 JSON/, null],
    ['/t/echo/a', { rawBody: '{}', headers: { 'content-type': 'text/plain' } }, /Content-Type/, null],
    ['/t/echo/a', { body: { name: 'a', extra: 1 } }, /extra/, 'additionalProperties'],
    ['/t/echo/a', { body: { name: 5 } }, /name/, 'type'],
    ['/t/echo/a', { body: { name: 'a', when: 'nope' } }, /when/, 'format'],
    ['/t/echo/a', { rawBody: '{"name":"a","__proto__":{"x":1}}', headers: json }, /forbidden key/, null],
    ['/t/echo/a?page=2', { body: { name: 'a' } }, /page/, 'type'],
    [`/t/echo/${'a'.repeat(201)}`, { body: { name: 'a' } }, /id/, 'maxLength'],
  ];
  for (const [path, init, message, rule] of cases) {
    const r = await call(layer, 'POST', path, { ...init, headers: { ...as('staff'), ...init.headers } });
    assert.deepEqual([r.status, r.json.error.code, Boolean(r.json.error.request_id)], [400, 'bad_input', true], path);
    assert.match(r.json.error.message, message, path);
    if (rule) assert.equal(r.json.error.details.rule, rule, path);
  }
});

test('access decisions, route-level authentication and path variants', async () => {
  const seen = [];
  const denials = [];
  let reached = 0;
  const get = (path, o) => route({ method: 'GET', path, ...o });
  const perm = {
    type: 'object',
    additionalProperties: false,
    properties: { store: { type: 'string', maxLength: 20 } },
  };
  const { layer } = makeLayer(
    [
      get('/t/public', { policy: { public: true, reason: 'webhook: fixture endpoint for tests' } }),
      get('/t/authed', {}),
      get('/t/perm', {
        policy: { permission: 'orders:read' },
        schema: { query: perm },
        scope: ({ query }) => ({ store_id: query.store ?? null }),
      }),
      route({ path: '/t/none', policy: undefined, schema: { body: nameBody } }),
      get('/t/special', {
        policy: { permission: 'special:read' },
        authenticate: async (i) =>
          i.headers['x-special'] === 'fixture'
            ? { id: 'svc', type: 'service', grants: ['special:read'] }
            : i.fallback(),
      }),
      get('/t/ping', {
        handler: async () => {
          reached += 1;
          return { body: {} };
        },
      }),
    ],
    {
      authorize: async (actor, name, info) => {
        seen.push([actor.id, name, info.scope]);
        return defaultAuthorize(actor, name);
      },
      onDenied: (r) => denials.push([r.route, r.reason, r.actorId]),
    },
  );
  const status = async (method, path, init) => (await call(layer, method, path, init)).status;
  assert.deepEqual(
    [
      await status('GET', '/t/public'),
      await status('GET', '/t/authed'),
      await status('GET', '/t/authed', { headers: as('staff') }),
      await status('GET', '/t/perm?store=s1'),
    ],
    [200, 401, 200, 401],
  );
  const denied = await call(layer, 'GET', '/t/perm?store=s1', { headers: as('staff') });
  assert.deepEqual(
    [denied.status, denied.json.error.code, await status('GET', '/t/perm?store=s1', { headers: as('su') })],
    [403, 'forbidden', 200],
  );
  assert.deepEqual(seen[0], ['staff-1', 'orders:read', { store_id: 's1' }]);
  for (const who of [{}, as('staff'), as('reader')])
    assert.equal(await status('POST', '/t/none', { headers: who, body: { name: 'a' } }), 403);
  assert.equal(await status('POST', '/t/none', { headers: as('su'), body: { name: 'a' } }), 200);
  assert.equal(
    await status('POST', '/t/none', { headers: as('staff'), rawBody: '{bad' }),
    403,
    'no policy decides before parsing',
  );
  assert.deepEqual(
    [
      await status('GET', '/t/special', { headers: { 'x-special': 'fixture' } }),
      await status('GET', '/t/special'),
      await status('GET', '/t/special', { headers: as('su') }),
    ],
    [200, 401, 200],
  );
  assert.deepEqual(denials[0], ['GET /t/authed', 'unauthenticated', null]);
  assert.ok(denials.some(([id, reason]) => id === 'POST /t/none' && reason === 'no_policy'));
  for (const path of ['/T/ping', '/t/ping/', '/t//ping', '/t/ping%2f', '/t/ping;x=1', '/t/%70ing/..'])
    assert.notEqual(await status('GET', path), 200, path);
  assert.equal(reached, 0);
  assert.equal(await status('GET', '/t/ping', { headers: as('staff') }), 200);
});

test('coercion and body cap', async () => {
  const pageSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { page: { type: 'integer', minimum: 1 } },
  };
  const { layer: strict } = makeLayer([route({ path: '/t/strict', schema: { body: nameBody, query: pageSchema } })]);
  const noCoerce = await call(strict, 'POST', '/t/strict?page=2', { headers: as('staff'), body: { name: 'a' } });
  assert.equal(noCoerce.status, 400);
  const { layer: coerce } = makeLayer([
    route({ path: '/t/coerce', coerceQuery: true, schema: { body: nameBody, query: pageSchema } }),
  ]);
  const coerced = await call(coerce, 'POST', '/t/coerce?page=2', { headers: as('staff'), body: { name: 'a' } });
  assert.deepEqual([coerced.status, coerced.json.page], [200, 2]);

  const { layer: nobody } = makeLayer([route({ path: '/t/nobody', schema: {} })]);
  assert.equal((await call(nobody, 'POST', '/t/nobody', { headers: as('staff'), body: { name: 'a' } })).status, 400);

  const exact = JSON.stringify({ s: 'abcdefgh' });
  const cap = Buffer.byteLength(exact);
  const { layer: capped } = makeLayer([
    route({
      path: '/t/cap',
      maxBodyBytes: cap,
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['s'],
          properties: { s: { type: 'string', maxLength: 100 } },
        },
      },
    }),
  ]);
  const ok = await call(capped, 'POST', '/t/cap', {
    headers: { ...as('staff'), 'content-type': 'application/json' },
    rawBody: exact,
  });
  assert.equal(ok.status, 200);
  const over = await call(capped, 'POST', '/t/cap', {
    headers: { ...as('staff'), 'content-type': 'application/json' },
    rawBody: JSON.stringify({ s: 'abcdefghi' }),
  });
  assert.equal(over.status, 413);
  const declared = await call(capped, 'POST', '/t/cap', {
    headers: { ...as('staff'), 'content-type': 'application/json', 'content-length': String(cap + 1) },
    rawBody: exact,
  });
  assert.equal(declared.status, 413);
  const badLen = await call(capped, 'POST', '/t/cap', {
    headers: { ...as('staff'), 'content-type': 'application/json', 'content-length': 'nope' },
    rawBody: exact,
  });
  assert.equal(badLen.status, 400);

  const streamBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"s":"'));
      controller.enqueue(new TextEncoder().encode(`${'b'.repeat(cap)}"}`));
      controller.close();
    },
  });
  const streamed = await capped.fetch(
    new Request('http://localhost/t/cap', {
      method: 'POST',
      headers: { ...as('staff'), 'content-type': 'application/json' },
      body: streamBody,
      duplex: 'half',
    }),
  );
  assert.equal(streamed.status, 413);
});

test('stages, version headers and security header lock', async () => {
  let stage = 'setup';
  const sunset = 'Wed, 01 Jan 2025 00:00:00 GMT';
  const { layer } = makeLayer(
    [
      defineRoute({
        method: 'GET',
        path: '/t/stage',
        stages: ['system'],
        policy: { authenticated: true },
        handler: async () => ({
          headers: {
            'x-content-type-options': 'override',
            'cache-control': 'public',
            'api-version': '99',
            'set-cookie': ['a=1', 'b=2'],
          },
          body: { ok: true },
        }),
      }),
      defineRoute({
        method: 'GET',
        path: '/t/public-cache',
        stages: STAGES,
        policy: { public: true, reason: 'health: cache fixture for tests' },
        handler: async () => ({ headers: { 'cache-control': 'public, max-age=60' }, body: { ok: true } }),
      }),
    ],
    {
      getStage: () => stage,
      versions: { supported: [0, 1], deprecated: { 0: sunset } },
    },
  );
  assert.equal((await call(layer, 'GET', '/t/stage', { headers: as('staff') })).status, 404);
  stage = 'system';
  const ok = await call(layer, 'GET', '/t/stage', { headers: as('staff') });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('api-version'), '1');
  assert.equal(ok.headers.get('deprecation'), null);
  assert.equal(ok.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('api-version'), '1');
  assert.deepEqual(
    ok.headers.getSetCookie?.() ?? [...ok.headers].filter(([k]) => k === 'set-cookie').map(([, v]) => v),
    ['a=1', 'b=2'],
  );

  const v0 = await call(layer, 'GET', '/t/stage', { headers: { ...as('staff'), 'api-version': '0' } });
  assert.deepEqual(
    [v0.headers.get('api-version'), v0.headers.get('deprecation'), v0.headers.get('sunset')],
    ['0', 'true', sunset],
  );
  const badV = await call(layer, 'GET', '/t/stage', { headers: { ...as('staff'), 'api-version': '7' } });
  assert.deepEqual([badV.status, badV.json.error.code, badV.json.error.details.supported], [400, 'bad_input', [0, 1]]);

  const pub = await call(layer, 'GET', '/t/public-cache');
  assert.equal(pub.headers.get('cache-control'), 'public, max-age=60');
});

test('error envelope, request id and shutdown refusal', async () => {
  for (const entry of errorCodes.codes) {
    const err = new HttpError(entry.code, 'm');
    assert.equal(err.status, entry.status);
    assert.equal(ERROR_STATUS[entry.code], entry.status);
    assert.equal(isListedCode(entry.code), true);
  }
  assert.throws(() => new HttpError('not_a_real_code', 'x'), TypeError);

  const errRoute = defineRoute({
    method: 'GET',
    path: '/t/err/:kind',
    stages: STAGES,
    policy: { public: true, reason: 'webhook: error fixture for tests' },
    handler: async (ctx) => {
      if (ctx.params.kind === 'listed') throw new HttpError('conflict', 'taken', { details: { id: 1 } });
      if (ctx.params.kind === 'mapped') {
        const e = new Error('mapped');
        e.code = 'not_found';
        throw e;
      }
      if (ctx.params.kind === 'boom') throw new Error('secret boom text');
      if (ctx.params.kind === 'bad-status') return { status: 99, body: {} };
      return { body: {} };
    },
  });
  const { layer, log } = makeLayer([errRoute]);

  const listed = await call(layer, 'GET', '/t/err/listed');
  assert.deepEqual([listed.status, listed.json.error.code, listed.json.error.details], [409, 'conflict', { id: 1 }]);
  const mapped = await call(layer, 'GET', '/t/err/mapped');
  assert.deepEqual([mapped.status, mapped.json.error.code], [404, 'not_found']);
  const boom = await call(layer, 'GET', '/t/err/boom');
  assert.deepEqual(
    [boom.status, boom.json.error.code, boom.json.error.message.includes('secret')],
    [500, 'internal_error', false],
  );
  assert.ok(log.records().some((r) => r.msg === 'request_failed'));
  assert.equal((await call(layer, 'GET', '/t/err/bad-status')).status, 500);

  const keep = await call(layer, 'GET', '/t/err/listed', { headers: { 'x-request-id': 'keep-this-id-01' } });
  assert.equal(keep.headers.get('x-request-id'), 'keep-this-id-01');
  const replace = await call(layer, 'GET', '/t/err/listed', { headers: { 'x-request-id': 'bad id' } });
  assert.notEqual(replace.headers.get('x-request-id'), 'bad id');

  const { layer: downLayer } = makeLayer([errRoute], {
    lifecycle: { isShuttingDown: () => true, track: () => () => {} },
  });
  const down = await call(downLayer, 'GET', '/t/err/listed');
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('retry-after'), '5');
});

test('idempotency hook sees key, template, actor and canonical body hash', async () => {
  const seen = [];
  let replay = null;
  const { layer } = makeLayer(
    [
      defineRoute({
        method: 'POST',
        path: '/t/idem',
        stages: STAGES,
        policy: { authenticated: true },
        idempotency: 'required',
        schema: { body: nameBody },
        handler: async () => ({ status: 201, body: { ok: true } }),
      }),
      defineRoute({
        method: 'POST',
        path: '/t/idem503',
        stages: STAGES,
        policy: { authenticated: true },
        idempotency: 'required',
        schema: { body: nameBody },
        handler: async () => ({ status: 503, body: { ok: false } }),
      }),
      defineRoute({
        method: 'POST',
        path: '/t/idem-none',
        stages: STAGES,
        policy: { authenticated: true },
        idempotency: 'none',
        schema: { body: nameBody },
        handler: async (ctx) => ({ body: { key: ctx.idempotencyKey } }),
      }),
    ],
    {
      idempotency: {
        begin: async (info) => {
          seen.push(info);
          if (replay) return { replay };
          let completed = false;
          let released = false;
          return {
            complete(result) {
              completed = true;
              replay = result;
              return completed;
            },
            release() {
              released = true;
              return released;
            },
          };
        },
      },
    },
  );

  const missing = await call(layer, 'POST', '/t/idem', { headers: as('staff'), body: { name: 'a' } });
  assert.equal(missing.json.error.code, 'idempotency_key_missing');
  const spaces = await call(layer, 'POST', '/t/idem', {
    headers: { ...as('staff'), 'idempotency-key': 'bad key' },
    body: { name: 'a' },
  });
  assert.equal(spaces.json.error.code, 'bad_input');

  const body = { name: 'a', when: undefined };
  const first = await call(layer, 'POST', '/t/idem', {
    headers: { ...as('staff'), 'idempotency-key': 'k1' },
    body: { when: '2020-01-01T00:00:00Z', name: 'a' },
  });
  assert.equal(first.status, 201);
  assert.equal(seen[0].key, 'k1');
  assert.equal(seen[0].route, '/t/idem');
  assert.equal(seen[0].actor.id, 'staff-1');
  assert.equal(seen[0].bodyHash, canonicalBodyHash({ when: '2020-01-01T00:00:00Z', name: 'a' }));
  assert.equal(seen[0].bodyHash, canonicalBodyHash({ name: 'a', when: '2020-01-01T00:00:00Z' }));

  const second = await call(layer, 'POST', '/t/idem', {
    headers: { ...as('staff'), 'idempotency-key': 'k1' },
    body: { name: 'a', when: '2020-01-01T00:00:00Z' },
  });
  assert.equal(second.headers.get('idempotent-replayed'), 'true');
  assert.equal(second.status, 201);

  let released = false;
  const { layer: layer503 } = makeLayer(
    [
      defineRoute({
        method: 'POST',
        path: '/t/idem503b',
        stages: STAGES,
        policy: { authenticated: true },
        idempotency: 'required',
        schema: { body: nameBody },
        handler: async () => ({ status: 503, body: { ok: false } }),
      }),
    ],
    {
      idempotency: {
        begin: async () => ({
          complete() {
            throw new Error('should not complete');
          },
          release() {
            released = true;
          },
        }),
      },
    },
  );
  assert.equal(
    (
      await call(layer503, 'POST', '/t/idem503b', {
        headers: { ...as('staff'), 'idempotency-key': 'k2' },
        body: { name: 'a' },
      })
    ).status,
    503,
  );
  assert.equal(released, true);

  const none = await call(layer, 'POST', '/t/idem-none', {
    headers: { ...as('staff'), 'idempotency-key': 'ignored' },
    body: { name: 'a' },
  });
  assert.deepEqual([none.status, none.json.key], [200, null]);
  void body;
});

test('layer binds scope before idempotency on prepared publishable and scoped routes', async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const als = new AsyncLocalStorage();
  const entries = new Map();
  const idempotency = {
    async begin({ key, bodyHash }) {
      const scope = als.getStore();
      const mapKey = `${scope?.tenant}:${scope?.store}:${key}`;
      if (entries.has(mapKey)) return { replay: entries.get(mapKey) };
      return {
        complete(result) {
          entries.set(mapKey, { status: result.status, headers: result.headers, body: result.body, bodyHash });
        },
        release() {},
      };
    },
  };

  const { layer } = makeLayer(
    [
      defineRoute({
        method: 'POST',
        path: '/t/pub-checkout',
        stages: STAGES,
        policy: { publishable: true },
        publicFields: (value) => value,
        idempotency: 'required',
        schema: { body: nameBody },
        prepare: async ({ headers }) => {
          const tenant = headers['x-test-tenant'];
          return {
            tenant,
            store: `s-${tenant}`,
            headers: { 'access-control-allow-origin': `https://${tenant}.example`, vary: 'Origin' },
            publishable: { keyId: `k-${tenant}`, via: 'key' },
          };
        },
        handler: async (ctx) => ({ status: 201, body: { tenant: ctx.tenant, bound: als.getStore() } }),
      }),
      defineRoute({
        method: 'POST',
        path: '/t/scoped-op',
        stages: STAGES,
        policy: { permission: 'orders:write' },
        scoped: true,
        idempotency: 'required',
        schema: { body: nameBody },
        handler: async (ctx) => ({ status: 200, body: { scope: ctx.scope, bound: als.getStore() } }),
      }),
    ],
    {
      idempotency,
      bindScope: (scope, fn) => als.run(scope, fn),
      resolveStoreScope: async ({ headers }) => ({
        tenantId: headers['x-tenant-id'],
        storeId: headers['x-store-id'],
        fromHeaders: true,
        async verifyActive() {
          if (headers['x-store-id'] === 'missing') {
            const { HttpError } = await import('../../src/http/errors.mjs');
            throw new HttpError('not_found', 'No such active store.');
          }
        },
      }),
      authorize: async (actor, _perm, { scope }) => {
        if (actor.superuser) return true;
        return scope?.tenant_id === 'tA' && scope?.store_id === 'sA';
      },
    },
  );

  // Same Idempotency-Key across two prepared publishable tenants does not collide, and replay preserves CORS headers.
  const a1 = await call(layer, 'POST', '/t/pub-checkout', {
    headers: { 'x-test-tenant': 'tA', 'idempotency-key': 'shared-key' },
    body: { name: 'a' },
  });
  const b1 = await call(layer, 'POST', '/t/pub-checkout', {
    headers: { 'x-test-tenant': 'tB', 'idempotency-key': 'shared-key' },
    body: { name: 'b' },
  });
  const a2 = await call(layer, 'POST', '/t/pub-checkout', {
    headers: { 'x-test-tenant': 'tA', 'idempotency-key': 'shared-key' },
    body: { name: 'a' },
  });
  assert.equal(a1.status, 201);
  assert.equal(b1.status, 201);
  assert.equal(a1.json.tenant, 'tA');
  assert.equal(b1.json.tenant, 'tB');
  assert.equal(a2.headers.get('idempotent-replayed'), 'true');
  assert.equal(a2.headers.get('access-control-allow-origin'), 'https://tA.example');

  // Non-superuser hitting tB/missing gets 403 before verifyActive runs (no 404 existence oracle).
  const denied = await call(layer, 'POST', '/t/scoped-op', {
    headers: { ...as('staff'), 'x-tenant-id': 'tB', 'x-store-id': 'missing', 'idempotency-key': 'k-deny' },
    body: { name: 'x' },
  });
  assert.equal(denied.status, 403);

  // Superuser hitting nonexistent store gets 404 after authorization succeeds.
  const notFound = await call(layer, 'POST', '/t/scoped-op', {
    headers: { ...as('su'), 'x-tenant-id': 'tB', 'x-store-id': 'missing', 'idempotency-key': 'k-miss' },
    body: { name: 'x' },
  });
  assert.equal(notFound.status, 404);

  const ok = await call(layer, 'POST', '/t/scoped-op', {
    headers: { ...as('su'), 'x-tenant-id': 'tB', 'x-store-id': 'sB', 'idempotency-key': 'k-ok' },
    body: { name: 'ok' },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.bound, { tenant: 'tB', store: 'sB' });
});
