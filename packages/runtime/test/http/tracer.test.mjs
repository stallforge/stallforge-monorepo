import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultAuthorize } from '../../src/http/access.mjs';
import { createRouteLayer } from '../../src/http/layer.mjs';
import { defineRoute, STAGES } from '../../src/http/route.mjs';
import { startServer } from '../../src/http/server.mjs';
import { bearerAuthenticate, capture } from './helpers.mjs';

test('one route through a real socket: validation, access control, envelope, headers and a clean log line', async () => {
  const log = capture();
  const layer = createRouteLayer({
    getStage: () => 'system',
    authorize: defaultAuthorize,
    authenticate: bearerAuthenticate,
    logger: log.logger,
  });
  const body = {
    type: 'object',
    additionalProperties: false,
    required: ['text'],
    properties: { text: { type: 'string', maxLength: 100 } },
  };
  layer.register(
    defineRoute({
      method: 'POST',
      path: '/api/echo',
      stages: STAGES,
      policy: { authenticated: true },
      idempotency: 'none',
      schema: { body },
      handler: async (ctx) => ({ status: 201, body: { echoed: ctx.body.text, actor: ctx.actor.id } }),
    }),
    defineRoute({
      method: 'GET',
      path: '/api/unguarded',
      stages: STAGES,
      handler: async () => ({ body: { reached: true } }),
    }),
  );
  const { server, port } = await startServer({ layer, port: 0 });
  const url = (p) => `http://127.0.0.1:${port}${p}`;
  const post = (auth, payload) =>
    fetch(url('/api/echo'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify(payload),
    });
  try {
    const good = await post({ authorization: 'Bearer staff' }, { text: 'hello' });
    assert.deepEqual([good.status, await good.json()], [201, { echoed: 'hello', actor: 'staff-1' }]);
    assert.deepEqual(
      ['x-content-type-options', 'referrer-policy', 'cache-control', 'api-version'].map((h) => good.headers.get(h)),
      ['nosniff', 'no-referrer', 'no-store', '0'],
    );
    const invalid = await post({ authorization: 'Bearer staff' }, { text: 5 });
    const failure = await invalid.json();
    assert.deepEqual(
      [invalid.status, failure.error.code, failure.error.request_id],
      [400, 'bad_input', invalid.headers.get('x-request-id')],
    );
    assert.equal((await post({}, { text: 'hi' })).status, 401);
    const unguarded = [];
    for (const auth of [{ authorization: 'Bearer staff' }, {}, { authorization: 'Bearer su' }])
      unguarded.push((await fetch(url('/api/unguarded'), { headers: auth })).status);
    assert.deepEqual(unguarded, [403, 403, 200]);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  const record = log.records().find((r) => r.event === 'http_request' && r.route === '/api/echo' && r.status === 201);
  assert.deepEqual([record?.method, record?.actor_id], ['POST', 'staff-1']);
  assert.equal(
    log.lines.some((line) => line.includes('Bearer')),
    false,
    'no credential reaches the log',
  );
});
