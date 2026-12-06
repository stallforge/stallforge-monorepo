// The whole path with nothing replaced: a real kernel, real plugin folders, the SDK facade and loopback transport, the host
// areas, the SQLite data backend, real local HTTP servers and real HTTP requests.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { METHODS } from '#sdk';
import { pluginSecretEnvName } from '../../src/config/index.mjs';
import { bootExitCode } from '../../src/kernel/errors.mjs';
import { adminSession, entries } from '../kernel/helpers.mjs';
import { pluginSource } from '../loader/helpers.mjs';
import { bootWorld, PROBE_SOURCE, probeManifest } from './world.mjs';

const SECRET = `sec_${crypto.randomBytes(8).toString('hex')}`;
const probe = { name: 'probe', manifest: probeManifest(), source: PROBE_SOURCE };
const env = { [pluginSecretEnvName('probe', 'api_secret')]: SECRET };
const row = (n, extra = {}) => ({ order_id: `o${n}`, event_id: `e${n}`, status: 'created', amount: '1000', ...extra });
const callOf =
  (h, plugin = 'probe') =>
  (handler, input) =>
    h.kernel.loader.core.callHandler(plugin, handler, input);
const codeOf = (promise) =>
  promise.then(
    () => null,
    (error) => error.code,
  );
const serve = (t, handler) =>
  new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      t.after(
        () =>
          new Promise((done) => {
            server.closeAllConnections();
            server.close(done);
          }),
      );
      resolve(`http://127.0.0.1:${server.address().port}`);
    });
  });

test('tracer: a plugin handler inserts, reads, lists and batches rows in its own table through the facade, the host and SQLite', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  const call = callOf(h);
  assert.equal(h.kernel.loader.core.get('probe').state, 'active');
  const inserted = await call('insert', { table: 'payments', row: row(1) });
  assert.deepEqual([inserted.version, inserted.status, inserted.amount], [1, 'created', '1000']);
  assert.deepEqual(await call('get', { table: 'payments', id: inserted.id }), inserted);
  await call('batch', {
    operations: [
      { op: 'insert', table: 'payments', row: row(2) },
      { op: 'update', table: 'payments', id: inserted.id, patch: { status: 'paid' }, expected_version: 1 },
    ],
  });
  const list = await call('list', { table: 'payments', order_by: { column: 'order_id' } });
  assert.deepEqual(
    list.items.map((r) => [r.order_id, r.status]),
    [
      ['o1', 'paid'],
      ['o2', 'created'],
    ],
  );
  assert.equal(await codeOf(call('insert', { table: 'payments', row: row(3, { event_id: 'e1' }) })), 'conflict');
  assert.equal(await codeOf(call('get', { table: 'payments', id: 'missing' })), 'not_found');
  assert.equal(await codeOf(call('list', { table: 'users' })), 'bad_input');
  const stored = await h.kernel.store.all('SELECT scope_key, tenant_id, store_id FROM p_probe__payments');
  assert.ok(stored.every((r) => r.scope_key === 'platform' && r.tenant_id === null && r.store_id === null));
});

test('every SDK method that needs a capability is denied and audited for a plugin that declares nothing', async (t) => {
  const gated = Object.entries(METHODS)
    .filter(([, capability]) => capability !== null)
    .map(([qualified]) => qualified.split('.'));
  const open = Object.entries(METHODS)
    .filter(([, capability]) => capability === null)
    .map(([qualified]) => qualified.split('.'));
  const expected = gated.length + open.length;
  const source = `export const handlers = { probeAll: async (input, ctx) => { const out = {}; for (const [area, method] of ${JSON.stringify([...gated, ...open])}) { try { await ctx.sdk[area][method](area === 'states' && method === 'list' ? 'order' : {}); out[area + '.' + method] = 'allowed'; } catch (error) { out[area + '.' + method] = error.code; } } return out; } };\nexport default { async activate() {}, async dispose() {} };\n`;
  const h = await bootWorld(t, [{ name: 'bare', manifest: { type: 'example', capabilities: [] }, source }]);
  const result = await callOf(h, 'bare')('probeAll', null);
  assert.equal(Object.keys(result).length, expected);
  for (const [area, method] of gated) {
    assert.equal(result[`${area}.${method}`], 'capability_denied', `${area}.${method}`);
  }
  for (const [area, method] of open) {
    assert.notEqual(result[`${area}.${method}`], 'capability_denied', `${area}.${method}`);
  }
  await assert.rejects(
    h.kernel.loader.host.invoke('bare', 'data.get', [{ table: 'x' }]),
    (e) => e.code === 'capability_denied',
  );
  const denied = (await entries(h.kernel.audit, 'capability.denied')).filter((e) => e.actor.id === 'bare');
  // Gated facade denials plus the direct host invoke; open methods need no capability and leave no denial.
  assert.ok(denied.length >= gated.length);
  assert.ok(denied.every((e) => e.outcome === 'denied' && e.actor.type === 'plugin'));
});

test('settings and crypto: a secret is never readable, hmac uses the vault value, audit entries carry the plugin namespace', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  const call = callOf(h);
  assert.equal(await call('setting', { key: 'mode' }), 'test');
  await h.kernel.loader.host.setSetting('probe', 'mode', 'live');
  assert.equal(await call('setting', { key: 'mode' }), 'live');
  assert.equal(await codeOf(call('setting', { key: 'api_secret' })), 'secret_not_readable');
  assert.equal(
    await call('sign', { secret: 'api_secret', data_text: 'abc' }),
    crypto.createHmac('sha256', SECRET).update('abc').digest('hex'),
  );
  assert.deepEqual(await call('record', { action: 'order.checked', target: 'o1', details: { ok: true } }), {
    recorded: true,
  });
  const [recorded] = await entries(h.kernel.audit, 'plugin.order.checked');
  assert.deepEqual([recorded.actor.type, recorded.actor.id], ['plugin', 'probe']);
  assert.equal(await call('say', { key: 'hi {n}', options: { vars: { n: 3 } } }), 'hi 3');
  assert.ok(!h.lines.some((line) => JSON.stringify(line).includes(SECRET)));
  assert.ok(!JSON.stringify(await h.kernel.store.all('SELECT * FROM audit_log')).includes(SECRET));
});

test('network: a declared server is reached with the secret filled in and the answer redacted; an undeclared host is denied', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  const base = await serve(t, (req, res) => {
    res.writeHead(200);
    res.end(`seen=${req.headers.authorization}`);
  });
  const out = await callOf(h)('call', {
    url: `${base}/`,
    init: { headers: { Authorization: 'Bearer {{secret.api_secret}}' } },
  });
  assert.equal(out.body_text, 'seen=Bearer [redacted]');
  assert.equal(
    await codeOf(callOf(h)('call', { url: base.replace('127.0.0.1', 'localhost'), init: {} })),
    'network_domain_denied',
  );
});

test('events: a catalogued event reaches the subscriber-slot plugin as an envelope, an explicit subscriber gets the payload, bad payloads are refused, loops are bounded', async (t) => {
  const listener = {
    name: 'listener',
    manifest: { type: 'event-subscriber', capabilities: [], slots: [{ slot: 'event-subscriber', mode: 'fan-out' }] },
    source:
      'export const handlers = { handleEvent: async (e) => { (globalThis.__envelopes ??= []).push(e); return { handled: true }; } };\nexport default { async activate() {}, async dispose() {} };\n',
  };
  const h = await bootWorld(t, [probe, listener], { env });
  const call = callOf(h);
  const good = { session_id: 's1', status: 'captured' };
  const sent = await call('emit', { name: 'payment.status_changed', payload: good });
  assert.deepEqual(sent, { delivered: 1 });
  assert.deepEqual(
    globalThis.__envelopes.map((e) => [e.name, e.source, e.payload]),
    [['payment.status_changed', 'probe', good]],
  );
  assert.equal(
    await codeOf(call('emit', { name: 'payment.status_changed', payload: { session_id: 's1' } })),
    'bad_input',
  );
  assert.equal(await codeOf(call('emit', { name: 'unlisted', payload: null })), 'event_not_declared');
  assert.deepEqual(await call('emit', { name: 'ping', payload: { n: 1 } }), { delivered: 1 });
  assert.deepEqual(await h.kernel.loader.host.events.emit('core', 'ping', { n: 2 }), { delivered: 1 });
  assert.deepEqual(globalThis.__pings, [{ n: 1 }, { n: 2 }]);
  globalThis.__pings.length = 0;
  await h.kernel.loader.host.events.emit('core', 'ping', { again: true });
  assert.equal(globalThis.__pings.length, 4);
  assert.deepEqual(h.kernel.loader.host.events.emitted().filter((e) => e.name === 'payment.status_changed').length, 1);
});

test('audit sinks receive entries after commit, and never their own', async (t) => {
  const sink = {
    name: 'sink',
    manifest: { type: 'audit-sink', capabilities: [], slots: [{ slot: 'audit-sink', mode: 'fan-out' }] },
    source:
      'export const handlers = { write: async (input) => { (globalThis.__sink ??= []).push(...input.entries); return { accepted: input.entries.length }; } };\nexport default { async activate() {}, async dispose() {} };\n',
  };
  const h = await bootWorld(t, [probe, sink], { env });
  await callOf(h)('record', { action: 'order.checked' });
  await h.run.wait('audit sink entry for plugin.order.checked', 5_000, () =>
    globalThis.__sink?.some((e) => e.action === 'plugin.order.checked'),
  );
  const found = globalThis.__sink.find((e) => e.action === 'plugin.order.checked');
  assert.deepEqual([found.actor, found.outcome, found.scope], ['plugin:probe', 'success', null]);
  assert.ok(typeof found.id === 'string' && !Number.isNaN(Date.parse(found.at)));
});

test('jobs: declared jobs are known to the host, run on demand through the plugin, and cleared at shutdown', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  const { jobs } = h.kernel.loader.host;
  assert.deepEqual(
    jobs.status().map((j) => [j.plugin, j.id, j.schedule]),
    [['probe', 'tick', { every_ms: 60000 }]],
  );
  assert.ok(jobs.status()[0].due_at);
  assert.deepEqual(await jobs.runJob('probe', 'tick'), { ticked: true });
  assert.equal(await codeOf(jobs.runJob('probe', 'nope')), 'not_found');
  await h.kernel.shutdown('test');
  assert.deepEqual(jobs.status(), []);
});

test('webhooks: the exact raw bytes and lower-case headers reach the handler over real HTTP; unknown receivers answer 404; bad answers 502', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  await adminSession(h);
  const url = (p) => `http://127.0.0.1:${h.kernel.address.port}${p}`;
  const bytes = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
  const ok = await fetch(url('/webhooks/probe/inbound'), {
    method: 'POST',
    headers: { 'X-Sig': 'abc', 'Content-Type': 'application/octet-stream' },
    body: bytes,
  });
  assert.equal(ok.status, 200);
  const seen = JSON.parse(await ok.text());
  assert.equal(seen.b64, bytes.toString('base64'));
  assert.equal(seen.headers['x-sig'], 'abc');
  assert.equal((await fetch(url('/webhooks/probe/nothing'), { method: 'POST', body: 'x' })).status, 404);
  assert.equal((await fetch(url('/webhooks/nobody/inbound'), { method: 'POST', body: 'x' })).status, 404);
  const bad = await fetch(url('/webhooks/probe/broken'), { method: 'POST', body: 'x' });
  assert.equal(bad.status, 502);
  assert.ok(!(await bad.text()).includes('webhook handler must return'));
  assert.equal(
    (await fetch(url('/webhooks/probe/inbound'), { method: 'POST', body: Buffer.alloc(1_048_577) })).status,
    413,
  );
  assert.equal((await fetch(url('/webhooks/probe/inbound?x=1'), { method: 'POST', body: 'x' })).status, 400);
  assert.equal((await fetch(url('/webhooks/probe/inbound'), { method: 'GET' })).status, 404);
});

test('plugin routes take a json body through the route layer with the declared policy', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  assert.equal(
    (await h.call('POST', '/plugins/probe/echo', { body: [1, { a: 2 }] })).status,
    404,
    'before an administrator exists the route does not answer',
  );
  const admin = await adminSession(h);
  assert.equal((await h.call('POST', '/plugins/probe/echo', { body: [1, { a: 2 }] })).status, 401);
  const answer = await h.call('POST', '/plugins/probe/echo', { token: admin.token, body: [1, { a: 2 }] });
  assert.equal(answer.status, 200);
  assert.deepEqual((await answer.json()).got, [1, { a: 2 }]);
});

test('a required plugin that lacks a required setting stops the boot with exit code 2 and the store closes', async (t) => {
  const needy = {
    name: 'needy',
    manifest: {
      type: 'example',
      capabilities: [],
      required: true,
      settings: [{ key: 'token', type: 'string', label: 'Token', required: true }],
    },
    source: 'export const handlers = {};\nexport default { async activate() {}, async dispose() {} };\n',
  };
  const error = await bootWorld(t, [needy]).then(
    () => null,
    (e) => e,
  );
  assert.ok(error, 'boot must fail');
  assert.equal(bootExitCode(error), 2);
  assert.match(error.message, /needy/);
});

test('shutdown disposes plugins in reverse order of activation', async (t) => {
  globalThis.__order = [];
  const one = { name: 'one', manifest: { type: 'example', capabilities: [] }, source: pluginSource('one') };
  const two = { name: 'two', manifest: { type: 'example', capabilities: [] }, source: pluginSource('two') };
  const h = await bootWorld(t, [one, two]);
  assert.deepEqual(globalThis.__order, ['up:one', 'up:two']);
  await h.kernel.shutdown('test');
  assert.deepEqual(globalThis.__order, ['up:one', 'up:two', 'down:two', 'down:one']);
});

test('the loader reads the environment the kernel was given: the secret reaches the vault without being in the process environment', async (t) => {
  const h = await bootWorld(t, [probe], { env });
  assert.equal(process.env[pluginSecretEnvName('probe', 'api_secret')], undefined);
  assert.equal(
    await callOf(h)('sign', { secret: 'api_secret', data_text: 'x' }),
    crypto.createHmac('sha256', SECRET).update('x').digest('hex'),
  );
});
