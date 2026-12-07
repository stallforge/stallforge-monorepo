import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { loadPlugin } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const allCapabilities = [
  'data:own',
  'events:emit',
  'events:subscribe',
  'jobs:register',
  'settings:read',
  'network:fetch',
  'crypto:use',
  'audit:write',
  'i18n:read',
];
const secretSetting = { key: 'api_secret', type: 'secret', required: true };

async function open(extra = {}, options = {}, files = {}) {
  const fixture = createFixture(options);
  const manifest = baseManifest({
    name: 'probe',
    capabilities: allCapabilities,
    settings: [
      secretSetting,
      { key: 'label', type: 'string', default: 'Example' },
      { key: 'mode', type: 'enum', values: ['test', 'live'], default: 'test' },
    ],
    ...extra,
  });
  const dir = makePluginDir({ manifest, files });
  const loaded = await loadPlugin({ dir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  return { ...fixture, sdk: loaded.plugin.sdk, loaded };
}
const code = (expected) => (error) => error.code === expected;

test('settings: declared defaults, operator values, undeclared keys and secrets', async () => {
  const { sdk, host } = await open();
  assert.equal(await sdk.settings.get('label'), 'Example');
  host.setSetting('probe', 'label', 'Changed');
  assert.equal(await sdk.settings.get('label'), 'Changed');
  assert.throws(() => host.setSetting('probe', 'mode', 'other'), code('bad_input'));
  await assert.rejects(() => sdk.settings.get('nope'), code('unknown_setting'));
  host.setSecret('probe', 'api_secret', crypto.randomBytes(16).toString('hex'));
  await assert.rejects(() => sdk.settings.get('api_secret'), code('secret_not_readable'));
});

test('crypto: hmac uses a secret the plugin cannot read, and the other calls are correct', async () => {
  const { sdk, host } = await open();
  const secret = crypto.randomBytes(24).toString('hex');
  await assert.rejects(() => sdk.crypto.hmac({ secret: 'api_secret', data_text: 'x' }), code('secret_not_set'));
  host.setSecret('probe', 'api_secret', secret);
  const expected = crypto.createHmac('sha256', secret).update('payload', 'utf8').digest('hex');
  assert.equal(await sdk.crypto.hmac({ secret: 'api_secret', data_text: 'payload' }), expected);
  assert.equal(
    await sdk.crypto.hmac({
      secret: 'api_secret',
      data_base64: Buffer.from('payload').toString('base64'),
      encoding: 'base64',
    }),
    Buffer.from(expected, 'hex').toString('base64'),
  );
  await assert.rejects(() => sdk.crypto.hmac({ secret: 'label', data_text: 'x' }), code('unknown_setting'));
  await assert.rejects(
    () => sdk.crypto.hmac({ secret: 'api_secret', data_text: 'x', data_base64: 'eA==' }),
    code('bad_input'),
  );
  assert.equal(
    await sdk.crypto.sha256({ data_text: 'abc' }),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(Buffer.from(await sdk.crypto.random_bytes({ length: 16 }), 'base64').length, 16);
  await assert.rejects(() => sdk.crypto.random_bytes({ length: 0 }), code('bad_input'));
  assert.equal(await sdk.crypto.compare({ a: 'same', b: 'same' }), true);
  assert.equal(await sdk.crypto.compare({ a: 'same', b: 'other' }), false);
  assert.equal(await sdk.crypto.compare({ a: 'a', b: 'a much longer value' }), false);
});

async function withServer(handler, fn) {
  const seen = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      seen.push({ headers: request.headers, body: Buffer.concat(chunks).toString('utf8'), url: request.url });
      handler(request, response, seen[seen.length - 1]);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test('network.fetch: the host puts the secret in, the plugin never sees it, and an echoed secret is redacted', async () => {
  await withServer(
    (_request, response, call) => {
      response.setHeader('content-type', 'application/json');
      response.setHeader('x-echo', call.headers.authorization ?? '');
      response.end(JSON.stringify({ seen: call.headers.authorization, body: call.body }));
    },
    async (base, seen) => {
      const { sdk, host } = await open({ network: { domains: ['127.0.0.1'] } }, { allowLoopback: true });
      const secret = crypto.randomBytes(24).toString('hex');
      host.setSecret('probe', 'api_secret', secret);
      const result = await sdk.network.fetch(`${base}/v1/x`, {
        method: 'POST',
        headers: { authorization: 'Bearer {{secret.api_secret}}' },
        body: 'token={{secret.api_secret}}',
        response: 'json',
      });
      assert.equal(seen[0].headers.authorization, `Bearer ${secret}`);
      assert.equal(seen[0].body, 'token={{secret.api_secret}}');
      assert.ok(!seen[0].body.includes(secret));
      assert.equal(result.status, 200);
      assert.equal(JSON.stringify(result).includes(secret), false);
      assert.ok(result.body_text.includes('[redacted]'));
      assert.equal(result.json.seen, 'Bearer [redacted]');
      assert.equal(result.headers['x-echo'], 'Bearer [redacted]');
    },
  );
});

test('network.fetch: a placeholder in the url is sent unchanged, only headers are filled', async () => {
  await withServer(
    (_request, response) => response.end('ok'),
    async (base, seen) => {
      const { sdk, host } = await open({ network: { domains: ['127.0.0.1'] } }, { allowLoopback: true });
      const secret = crypto.randomBytes(24).toString('hex');
      host.setSecret('probe', 'api_secret', secret);
      await sdk.network.fetch(`${base}/p/{{secret.api_secret}}?k={{secret.api_secret}}`);
      assert.ok(!seen[0].url.includes(secret));
      assert.equal(decodeURIComponent(seen[0].url), '/p/{{secret.api_secret}}?k={{secret.api_secret}}');
    },
  );
});

test('network.fetch: json mode, bad json, redirects, timeout bounds and the timeout itself', async () => {
  await withServer(
    (request, response) => {
      if (request.url === '/text') response.end('not json');
      else if (request.url === '/redirect') {
        response.statusCode = 302;
        response.setHeader('location', 'http://127.0.0.1:1/elsewhere');
        response.end();
      } else if (request.url === '/slow') setTimeout(() => response.end('late'), 500).unref();
      else response.end('');
    },
    async (base) => {
      const { sdk } = await open({ network: { domains: ['127.0.0.1'] } }, { allowLoopback: true });
      await assert.rejects(() => sdk.network.fetch(`${base}/text`, { response: 'json' }), code('bad_response_json'));
      assert.equal((await sdk.network.fetch(`${base}/text`)).body_text, 'not json');
      assert.equal((await sdk.network.fetch(`${base}/empty`, { response: 'json' })).json, null);
      assert.equal((await sdk.network.fetch(`${base}/redirect`)).status, 302);
      for (const timeout_ms of [0, 30_001, 1.5])
        await assert.rejects(() => sdk.network.fetch(`${base}/text`, { timeout_ms }), code('bad_input'));
      await assert.rejects(() => sdk.network.fetch(`${base}/slow`, { timeout_ms: 50 }), code('network_timeout'));
      await assert.rejects(
        () => sdk.network.fetch(`${base}/text`, { headers: { a: '{{secret.api_secret}}' } }),
        code('secret_not_set'),
      );
      await assert.rejects(
        () => sdk.network.fetch(`${base}/text`, { headers: { a: '{{secret.label}}' } }),
        code('unknown_setting'),
      );
    },
  );
});

test('network.fetch: integer amounts reach only the declared integer amount host, and nothing else is relaxed', async () => {
  await withServer(
    (_request, response) => response.end('{"amount":29900}'),
    async (base, seen) => {
      const network = { domains: ['127.0.0.1', 'localhost'], integer_amount_host: '127.0.0.1' };
      const { sdk } = await open({ network }, { allowLoopback: true });
      const sent = ['{"amount":29900,"currency":"INR"}', '{"amount":0}', '{"notes":{"amount":5}}'];
      for (const body of sent)
        assert.equal((await sdk.network.fetch(`${base}/v1/orders`, { method: 'POST', body })).status, 200);
      assert.deepEqual(
        seen.map((call) => call.body),
        sent,
      );
      await assert.rejects(
        () => sdk.network.fetch(`${base}/v1/orders`, { response: 'json' }),
        code('bad_response_json'),
      );
      const other = base.replace('127.0.0.1', 'localhost');
      const refused = [
        [base, '{"amount":1.5}'],
        [base, '{"amount":-1}'],
        [base, '{"amount":9007199254740993}'],
        [base, '{"price":5}'],
        [base, '{"refund_amount":5}'],
        [base, '{"total_minor":5}'],
        [other, '{"amount":5}'],
      ];
      for (const [url, body] of refused)
        await assert.rejects(
          () => sdk.network.fetch(`${url}/`, { method: 'POST', body }),
          code('bad_input'),
          `${url} ${body}`,
        );
      const plain = await open({ network: { domains: ['127.0.0.1'] } }, { allowLoopback: true });
      await assert.rejects(
        () => plain.sdk.network.fetch(`${base}/`, { method: 'POST', body: '{"amount":5}' }),
        code('bad_input'),
      );
      assert.equal(seen.length, 4);
    },
  );
});

test('network.fetch: undeclared domains, private addresses and non-https urls are refused', async () => {
  const strict = await open({ network: { domains: ['127.0.0.1', 'api.example.test'] } });
  await assert.rejects(() => strict.sdk.network.fetch('https://other.example.test/'), code('network_domain_denied'));
  await assert.rejects(() => strict.sdk.network.fetch('https://127.0.0.1/'), code('network_address_denied'));
  await assert.rejects(() => strict.sdk.network.fetch('http://api.example.test/'), code('bad_input'));
  await assert.rejects(() => strict.sdk.network.fetch('not a url'), code('bad_input'));
  await assert.rejects(() => strict.sdk.network.fetch(5), code('bad_input'));
});

test('network.fetch: the answer is read as a stream and cut off once it passes the size limit', async () => {
  let written = 0;
  let markClosed;
  const closed = new Promise((resolve) => {
    markClosed = resolve;
  });
  await withServer(
    (_request, response) => {
      response.on('close', markClosed);
      const chunk = Buffer.alloc(64 * 1024, 97);
      const push = () => {
        if (response.destroyed || response.writableEnded) return;
        if (written >= 400) {
          response.end();
          return;
        }
        written += 1;
        response.write(chunk);
        setTimeout(push, 1);
      };
      push();
    },
    async (base) => {
      const { sdk } = await open({ network: { domains: ['127.0.0.1'] } }, { allowLoopback: true });
      await assert.rejects(() => sdk.network.fetch(`${base}/big`), code('payload_too_large'));
      const guard = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('the server connection was not closed')), 5000).unref(),
      );
      await Promise.race([closed, guard]);
      // 400 chunks of 64 KiB are 25 MiB; the limit is 1 MiB, so the host must have stopped reading early.
      assert.ok(written < 100, `the server wrote ${written} chunks, so the body was not cut off early`);
    },
  );
});

test('money and dates at the boundary: events, audit, fetch bodies and fetch answers', async () => {
  await withServer(
    (request, response) => {
      response.setHeader('content-type', 'application/json');
      response.end(
        request.url === '/ok'
          ? '{"amount":"1000","created_at":"2026-12-01T10:00:00Z","attempts":2}'
          : '{"amount":1000}',
      );
    },
    async (base, seen) => {
      const { sdk, host } = await open(
        { events: { emits: ['thing.happened'] }, network: { domains: ['127.0.0.1'] } },
        { allowLoopback: true },
      );
      const refuses = (reason, path) => (error) =>
        error.code === 'bad_input' && error.details.reason === reason && error.details.path === path;
      await assert.rejects(
        () => sdk.events.emit('thing.happened', { order: 'o1', amount: 1000 }),
        refuses('money_not_string', '$.amount'),
      );
      await assert.rejects(
        () => sdk.events.emit('thing.happened', { lines: [{ refunded_minor: 5 }] }),
        refuses('money_not_string', '$.lines[0].refunded_minor'),
      );
      await assert.rejects(
        () => sdk.events.emit('thing.happened', { created_at: 1_700_000_000 }),
        refuses('date_not_iso', '$.created_at'),
      );
      await assert.rejects(
        () => sdk.audit.record({ action: 'thing.done', details: { total: 10 } }),
        refuses('money_not_string', '$.details.total'),
      );
      await assert.rejects(
        () => sdk.audit.record({ action: 'thing.done', details: { due_date: '1 Dec 2026' } }),
        refuses('date_not_iso', '$.details.due_date'),
      );
      assert.equal(host.audit.filter((item) => item.action === 'thing.done').length, 0);
      assert.deepEqual(
        await sdk.events.emit('thing.happened', { amount: '1000', created_at: '2026-12-01T10:00:00Z', attempts: 2 }),
        { delivered: 0 },
      );
      assert.deepEqual(await sdk.audit.record({ action: 'thing.done', details: { total: '10', at: null } }), {
        recorded: true,
      });

      await assert.rejects(
        () => sdk.network.fetch(`${base}/x`, { method: 'POST', body: JSON.stringify({ price: 5 }) }),
        refuses('money_not_string', '$.price'),
      );
      assert.equal(seen.length, 0, 'a refused body must never reach the server');
      assert.equal(
        (await sdk.network.fetch(`${base}/x`, { method: 'POST', body: JSON.stringify({ price: '5' }) })).status,
        200,
      );
      assert.equal((await sdk.network.fetch(`${base}/x`, { method: 'POST', body: 'amount=1000' })).status, 200);
      await assert.rejects(
        () => sdk.network.fetch(`${base}/numeric`, { response: 'json' }),
        (error) => error.code === 'bad_response_json' && error.details.reason === 'money_not_string',
      );
      assert.ok((await sdk.network.fetch(`${base}/numeric`)).body_text.includes('1000'));
      assert.equal((await sdk.network.fetch(`${base}/ok`, { response: 'json' })).json.amount, '1000');
    },
  );
});

const subscriber = `export default { async activate(ctx) { await ctx.sdk.events.on('order.placed', 'onOrder'); } };
export const handlers = {
  async onOrder(input, ctx) { await ctx.sdk.audit.record({ action: 'order.seen', details: input }); return null; },
  async broken() { throw Object.assign(new Error('nope'), { code: 'made_up_code' }); },
};`;

test('events: only declared events are accepted, handlers are called by name, a failing handler does not stop the others', async () => {
  const fixture = createFixture();
  const manifestA = baseManifest({
    name: 'sub-a',
    entry: 'index.mjs',
    capabilities: ['events:subscribe', 'audit:write'],
    events: { subscribes: ['order.placed'] },
  });
  const manifestB = baseManifest({
    name: 'sub-b',
    entry: 'index.mjs',
    capabilities: ['events:subscribe', 'events:emit', 'audit:write'],
    events: { subscribes: ['order.placed'], emits: ['thing.happened'] },
  });
  const a = await loadPlugin({
    dir: makePluginDir({ manifest: manifestA, files: { 'index.mjs': subscriber } }),
    ...fixture,
  });
  const b = await loadPlugin({
    dir: makePluginDir({ manifest: manifestB, files: { 'index.mjs': subscriber.replace("'onOrder'", "'broken'") } }),
    ...fixture,
  });
  assert.equal(a.state, 'active', a.errors.join('; '));
  assert.equal(b.state, 'active', b.errors.join('; '));
  await assert.rejects(() => b.plugin.sdk.events.emit('order.placed', {}), code('event_not_declared'));
  await assert.rejects(() => b.plugin.sdk.events.on('order.shipped', 'broken'), code('event_not_declared'));
  await assert.rejects(() => b.plugin.sdk.events.on('order.placed', 'missingHandler'), code('unknown_handler'));
  assert.deepEqual(await b.plugin.sdk.events.emit('thing.happened', { n: 1 }), { delivered: 0 });
  assert.deepEqual(await fixture.host.emitExternal('order.placed', { id: 'o1' }), { delivered: 1 });
  const seen = fixture.host.audit.filter((item) => item.action === 'order.seen');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].plugin, 'sub-a');
  assert.deepEqual(fixture.host.logs, [
    { plugin: 'sub-b', message: 'handler_failed', fields: { handler: 'broken', code: 'handler_failed' } },
  ]);
});

test('a handler that throws a code outside the closed list becomes handler_failed with the original kept', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({
    dir: makePluginDir({
      manifest: baseManifest({
        name: 'thrower',
        entry: 'index.mjs',
        events: { subscribes: ['order.placed'] },
        capabilities: ['events:subscribe', 'audit:write'],
      }),
      files: { 'index.mjs': subscriber },
    }),
    ...fixture,
  });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  await assert.rejects(
    () => fixture.host.callHandler('thrower', 'broken'),
    (error) => error.code === 'handler_failed' && error.details.plugin_code === 'made_up_code',
  );
});

const jobSource = `export default { async activate() {} };
export const handlers = { async sweep() { return { swept: true }; } };`;

test('jobs: declared in the manifest, run by the host, schedule changed through the sdk, undeclared ids refused', async () => {
  const { sdk, host } = await open(
    { entry: 'index.mjs', jobs: [{ id: 'sweep', handler: 'sweep', every_ms: 60_000 }] },
    {},
    { 'index.mjs': jobSource },
  );
  assert.deepEqual(
    host.listJobs().map((job) => [job.id, job.handler, job.schedule]),
    [['sweep', 'sweep', { every_ms: 60_000 }]],
  );
  assert.deepEqual(await host.runJob('probe', 'sweep'), { swept: true });
  assert.equal(await sdk.jobs.register('sweep', { cron: '0 3 * * *' }), null);
  assert.deepEqual(host.listJobs()[0].schedule, { cron: '0 3 * * *' });
  await assert.rejects(() => sdk.jobs.register('sweep', { every_ms: 10 }), code('bad_input'));
  await assert.rejects(() => sdk.jobs.register('other', { every_ms: 5000 }), code('bad_input'));
  await sdk.jobs.cancel('sweep');
  await assert.rejects(() => host.runJob('probe', 'sweep'), code('not_found'));
});

test('audit and i18n', async () => {
  const { sdk, host } = await open();
  assert.deepEqual(await sdk.audit.record({ action: 'thing.done', target: 'x', details: { n: 1 } }), {
    recorded: true,
  });
  assert.equal(host.audit.at(-1).source, 'plugin');
  await assert.rejects(() => sdk.audit.record({ action: 'Bad Action' }), code('bad_input'));
  host.setTranslations('probe', 'de', { greet: 'Hallo {name}, du hast {count} Dinge' });
  assert.equal(
    await sdk.i18n.translate('greet', { locale: 'de', vars: { name: 'Ada', count: 3 } }),
    'Hallo Ada, du hast 3 Dinge',
  );
  assert.equal(await sdk.i18n.translate('greet', { locale: 'fr' }), 'greet');
});

const webhookSource = `export default { async activate() {} };
export const handlers = {
  async handleWebhook(input, ctx) {
    const expected = await ctx.sdk.crypto.hmac({ secret: 'api_secret', data_text: input.body_text });
    const ok = await ctx.sdk.crypto.compare({ a: expected, b: input.headers['x-signature'] ?? '' });
    return { status: ok ? 200 : 401, body_text: JSON.stringify({ length: input.body_text.length, b64: input.body_base64, names: Object.keys(input.headers) }) };
  },
  async wrongShape() { return { ok: true }; },
};`;

test('webhooks: lowercase headers, the body byte for byte, signature check through hmac, a bad answer is refused', async () => {
  const { host } = await open(
    {
      entry: 'index.mjs',
      webhooks: [
        { name: 'provider', handler: 'handleWebhook' },
        { name: 'broken', handler: 'wrongShape' },
      ],
    },
    {},
    { 'index.mjs': webhookSource },
  );
  const secret = crypto.randomBytes(24).toString('hex');
  host.setSecret('probe', 'api_secret', secret);
  const body = Buffer.from(' {"a": 1,\n "é": "ü"}  ', 'utf8');
  const signature = crypto.createHmac('sha256', secret).update(body.toString('utf8')).digest('hex');
  const good = await host.deliverWebhook('probe', 'provider', {
    headers: { 'X-Signature': signature, 'Content-Type': 'application/json' },
    body,
  });
  assert.equal(good.status, 200);
  const parsed = JSON.parse(good.body_text);
  assert.equal(parsed.b64, body.toString('base64'));
  assert.equal(parsed.length, body.toString('utf8').length);
  assert.deepEqual(parsed.names.sort(), ['content-type', 'x-signature']);
  const forged = await host.deliverWebhook('probe', 'provider', { headers: { 'X-Signature': 'bad' }, body });
  assert.equal(forged.status, 401);
  await assert.rejects(() => host.deliverWebhook('probe', 'broken', { body: 'x' }), code('bad_webhook_response'));
  await assert.rejects(() => host.deliverWebhook('probe', 'unknown', { body: 'x' }), code('not_found'));
});

test('crypto: password_hash and password_verify round-trip on fake host and enforce capability, shape and bounds', async () => {
  const { sdk, host } = await open();
  const password = 'correct horse battery staple';
  const { hash } = await sdk.crypto.password_hash({ password });
  assert.ok(hash.startsWith('$fake-scrypt$'));

  assert.deepEqual(await sdk.crypto.password_verify({ password, hash }), { ok: true, needs_rehash: false });
  assert.deepEqual(await sdk.crypto.password_verify({ password: 'wrong password', hash }), {
    ok: false,
    needs_rehash: false,
  });
  assert.deepEqual(await sdk.crypto.password_verify({ password, hash: '' }), { ok: false, needs_rehash: false });
  assert.deepEqual(await sdk.crypto.password_verify({ password, hash: 'garbage' }), {
    ok: false,
    needs_rehash: false,
  });

  await assert.rejects(
    () => sdk.crypto.password_hash({ password: 'short' }),
    (err) => err.code === 'bad_input' && err.details?.reason === 'password_policy',
  );
  await assert.rejects(
    () => sdk.crypto.password_hash({ password: 'a'.repeat(129) }),
    (err) => err.code === 'bad_input' && err.details?.reason === 'password_policy',
  );
  await assert.rejects(() => sdk.crypto.password_hash({ password, extra: 1 }), code('bad_input'));
  await assert.rejects(() => sdk.crypto.password_hash({}), code('bad_input'));
  await assert.rejects(() => sdk.crypto.password_verify({ password, hash, extra: 1 }), code('bad_input'));
  await assert.rejects(() => sdk.crypto.password_verify({ password, hash: 123 }), code('bad_input'));
  await assert.rejects(() => host.invoke('probe', 'crypto.nope', [{}]), code('unknown_method'));

  const restricted = await open({ capabilities: allCapabilities.filter((cap) => cap !== 'crypto:use') });
  await assert.rejects(() => restricted.sdk.crypto.password_hash({ password }), code('capability_denied'));
  await assert.rejects(() => restricted.sdk.crypto.password_verify({ password, hash }), code('capability_denied'));
  await assert.rejects(
    () => restricted.host.invoke('probe', 'crypto.password_hash', [{ password }]),
    code('capability_denied'),
  );
  await assert.rejects(
    () => restricted.host.invoke('probe', 'crypto.password_verify', [{ password, hash }]),
    code('capability_denied'),
  );
});

test('sessions: issue_customer and revoke_customer on fake host enforce store scope, input rules and capability', async () => {
  const { sdk, host } = await open({
    capabilities: [...allCapabilities, 'sessions:customer'],
  });
  const issued = await sdk.sessions.issue_customer({ customer_id: 'cust_1', ttl_seconds: 600 });
  assert.ok(issued.session_id.length > 0);
  assert.ok(issued.set_cookie.startsWith('sf_sid=sfc_'));
  assert.ok(issued.set_cookie.includes('SameSite=Lax; Max-Age=600; Secure'));

  const revoked = await sdk.sessions.revoke_customer({ session_id: issued.session_id });
  assert.equal(revoked.revoked, 1);
  assert.equal(revoked.clear_cookie, 'sf_sid=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure');

  const s2 = await sdk.sessions.issue_customer({ customer_id: 'cust_2' });
  const s3 = await sdk.sessions.issue_customer({ customer_id: 'cust_2' });
  const bulk = await sdk.sessions.revoke_customer({ customer_id: 'cust_2', except_session_id: s3.session_id });
  assert.equal(bulk.revoked, 1);
  assert.equal((await sdk.sessions.revoke_customer({ session_id: s2.session_id })).revoked, 0);

  await assert.rejects(() => sdk.sessions.issue_customer({ customer_id: '' }), code('bad_input'));
  await assert.rejects(
    () => sdk.sessions.issue_customer({ customer_id: 'cust_1', ttl_seconds: 10 }),
    code('bad_input'),
  );
  await assert.rejects(() => sdk.sessions.revoke_customer({}), code('bad_input'));
  await assert.rejects(
    () => sdk.sessions.revoke_customer({ session_id: s3.session_id, customer_id: 'cust_2' }),
    code('bad_input'),
  );

  host.setScope({ tenant: null, store: null });
  await assert.rejects(() => sdk.sessions.issue_customer({ customer_id: 'cust_1' }), code('precondition_failed'));

  const denied = await open();
  await assert.rejects(() => denied.sdk.sessions.issue_customer({ customer_id: 'cust_1' }), code('capability_denied'));
  await assert.rejects(
    () => denied.host.invoke('probe', 'sessions.revoke_customer', [{ session_id: 's1' }]),
    code('capability_denied'),
  );
});
