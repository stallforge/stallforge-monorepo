// Conformance cases: webhooks, routes, events and jobs, the data API.
import assert from 'node:assert/strict';
import { spec } from './helpers.mjs';

export const casesIo = [];
const add = (group, id, run) => casesIo.push({ group, id, run });
const hook = { webhooks: [{ name: 'inbound', handler: 'receive' }] };
const routes = {
  routes: [{ method: 'GET', path: '/items/:id', handler: 'getItem', policy: 'items:read' }],
  policies: [{ resource: 'items', operations: ['read'] }],
};
const routesGetAndPost = {
  routes: [
    { method: 'GET', path: '/items/:id', handler: 'getItem', policy: 'items:read' },
    { method: 'POST', path: '/items/:id', handler: 'getItem', policy: 'items:read' },
  ],
  policies: [{ resource: 'items', operations: ['read'] }],
};

add('webhooks', 'a-webhook-gets-lowercase-headers-and-the-raw-body', async ({ host, up }) => {
  const body =
    'async receive(input) { return { status: 200, body_text: JSON.stringify({ h: Object.keys(input.headers).sort(), t: input.body_text, b: input.body_base64 }) }; }';
  await up(spec('c-hook', body, hook));
  const text = '{"a": 1}\n';
  const answer = await host.deliverWebhook('c-hook', 'inbound', {
    headers: { 'X-One': '1', 'Content-Type': 'text/plain' },
    body: text,
  });
  assert.equal(answer.status, 200);
  assert.deepEqual(JSON.parse(answer.body_text), {
    h: ['content-type', 'x-one'],
    t: text,
    b: Buffer.from(text).toString('base64'),
  });
});

add('webhooks', 'a-webhook-answer-needs-a-status-and-a-body', async ({ host, up, rejects }) => {
  await up(spec('c-badhook', "async receive() { return { status: '200' }; }", hook));
  await rejects(host.deliverWebhook('c-badhook', 'inbound', { body: 'x' }), 'bad_webhook_response');
});

add('webhooks', 'a-webhook-that-is-not-declared-is-not-found', async ({ host, up, rejects }) => {
  await up(spec('c-nohook', 'async a() {}'));
  await rejects(host.deliverWebhook('c-nohook', 'inbound', { body: 'x' }), 'not_found');
});

add('routes', 'a-route-receives-the-call-shape-and-answers', async ({ host, up }) => {
  // Real HTTP stacks do not carry a body on GET; the shape case uses POST for the body and a GET without one.
  const body =
    "async getItem(input) { return { status: 201, headers: { 'X-Echo': input.headers['x-req'] }, body: { id: input.params.id, q: input.query.q, method: input.method, path: input.path, body: input.body } }; }";
  await up(spec('c-route', body, routesGetAndPost));
  const posted = await host.callRoute('c-route', {
    method: 'POST',
    path: '/items/42',
    query: { q: '1' },
    headers: { 'X-Req': 'a' },
    body: { z: 1 },
  });
  assert.deepEqual(posted, {
    status: 201,
    headers: { 'x-echo': 'a' },
    body: { id: '42', q: '1', method: 'POST', path: '/items/42', body: { z: 1 } },
  });
  const got = await host.callRoute('c-route', {
    method: 'GET',
    path: '/items/42',
    query: { q: '1' },
    headers: { 'X-Req': 'a' },
  });
  assert.deepEqual(got, {
    status: 201,
    headers: { 'x-echo': 'a' },
    body: { id: '42', q: '1', method: 'GET', path: '/items/42', body: null },
  });
});

add('routes', 'route-errors-are-answers-in-the-error-envelope', async ({ host, up }) => {
  await up(
    spec(
      'c-routeerr',
      "async getItem() { throw Object.assign(new Error('no such item'), { code: 'not_found' }); }",
      routes,
    ),
  );
  const missing = await host.callRoute('c-routeerr', { method: 'GET', path: '/items/1' });
  assert.deepEqual(missing, {
    status: 404,
    headers: {},
    body: { error: { code: 'not_found', message: 'no such item', details: null } },
  });
  assert.equal((await host.callRoute('c-routeerr', { method: 'GET', path: '/other' })).body.error.code, 'not_found');
  assert.equal((await host.callRoute('nobody', { method: 'GET', path: '/items/1' })).body.error.code, 'unknown_plugin');
});

const subscriber = (name, onPing) =>
  spec(
    name,
    `async onPing() { ${onPing} },\nasync seen() { return { seen }; }`,
    { capabilities: ['events:subscribe'], events: { subscribes: ['ping'] } },
    'let seen = 0;',
    "await ctx.sdk.events.on('ping', 'onPing');",
  );

add('events-and-jobs', 'a-subscriber-receives-a-declared-event', async ({ host, up }) => {
  await up(subscriber('c-sub', 'seen += 1; return null;'));
  assert.deepEqual(await host.emitExternal('ping', { n: 1 }), { delivered: 1 });
  assert.deepEqual(await host.callHandler('c-sub', 'seen'), { seen: 1 });
});

add('events-and-jobs', 'a-failing-subscriber-does-not-stop-the-others', async ({ host, up }) => {
  await up(subscriber('c-sub-bad', "throw new Error('boom');"));
  await up(subscriber('c-sub-good', 'seen += 1; return null;'));
  assert.deepEqual(await host.emitExternal('ping', { n: 1 }), { delivered: 1 });
  assert.deepEqual(await host.callHandler('c-sub-good', 'seen'), { seen: 1 });
});

add('events-and-jobs', 'a-job-runs-by-its-declared-id', async ({ host, up, rejects }) => {
  await up(
    spec('c-job', 'async tick() { return { ticked: true }; }', {
      jobs: [{ id: 'tick', handler: 'tick', every_ms: 60000 }],
    }),
  );
  assert.deepEqual(await host.runJob('c-job', 'tick'), { ticked: true });
  await rejects(host.runJob('c-job', 'nope'), 'not_found');
});

const tables = [
  {
    name: 'items',
    columns: [
      { name: 'label', type: 'text' },
      { name: 'qty', type: 'integer' },
    ],
    indexes: [{ columns: ['label'] }],
  },
  { name: 'seen', columns: [{ name: 'event_id', type: 'text' }], unique: [['event_id']] },
];
const data = { capabilities: ['data:own'], tables };
const proxy = 'async data(input, ctx) { return ctx.sdk.data[input.op](input.args); }';

add('data', 'rows-can-be-inserted-read-updated-listed-and-deleted', async ({ host, up, rejects }) => {
  await up(spec('c-data', proxy, data));
  const call = (op, args) => host.callHandler('c-data', 'data', { op, args });
  const row = await call('insert', { table: 'items', row: { label: 'a', qty: 1 } });
  assert.equal(typeof row.id, 'string');
  assert.equal(row.version, 1);
  assert.equal((await call('get', { table: 'items', id: row.id })).label, 'a');
  const next = await call('update', { table: 'items', id: row.id, patch: { qty: 2 }, expected_version: 1 });
  assert.equal(next.version, 2);
  assert.equal(next.qty, 2);
  await rejects(
    call('update', { table: 'items', id: row.id, patch: { qty: 3 }, expected_version: 1 }),
    'version_conflict',
  );
  assert.equal((await call('list', { table: 'items', where: { label: 'a' }, limit: 10 })).items.length, 1);
  assert.deepEqual(await call('delete', { table: 'items', id: row.id }), { deleted: true });
  await rejects(call('get', { table: 'items', id: row.id }), 'not_found');
});

add('data', 'a-batch-with-a-row-absent-precondition-applies-once', async ({ host, up, rejects }) => {
  await up(spec('c-batch', proxy, data));
  const call = (op, args) => host.callHandler('c-batch', 'data', { op, args });
  const args = {
    preconditions: [{ kind: 'row_absent', table: 'seen', key: { event_id: 'e1' } }],
    operations: [{ op: 'insert', table: 'seen', row: { event_id: 'e1' } }],
  };
  await call('batch', args);
  await rejects(call('batch', args), 'precondition_failed');
  assert.equal((await call('list', { table: 'seen' })).items.length, 1);
});

add('data', 'plugins-do-not-see-each-others-rows', async ({ host, up }) => {
  await up(spec('c-one', proxy, data));
  await up(spec('c-two', proxy, data));
  await host.callHandler('c-one', 'data', { op: 'insert', args: { table: 'items', row: { label: 'mine', qty: 1 } } });
  const other = await host.callHandler('c-two', 'data', { op: 'list', args: { table: 'items' } });
  assert.equal(other.items.length, 0);
});
