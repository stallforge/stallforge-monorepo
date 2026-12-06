import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import slots from '#contracts/slots.json' with { type: 'json' };
import { loadPlugin } from '../src/loader.mjs';
import { defineSuite, runHostCases, runPluginCases, runSlotSuite } from '../src/slot-suite.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';
import { referenceDir } from '../tools/lib/reference.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const suitesDir = path.join(root, 'slot-suites');
const paymentDir = path.join(root, 'fixtures/fake-payment');

test('there is exactly one suite file per slot in the registry, and the generator check agrees', () => {
  const files = fs
    .readdirSync(suitesDir)
    .filter((name) => name.endsWith('.suite.mjs'))
    .sort();
  assert.deepEqual(files, slots.slots.map((slot) => `${slot.name}.suite.mjs`).sort());
  assert.equal(files.length, 20);
  assert.equal(spawnSync('node', ['tools/gen-slot-suites.mjs', '--check'], { cwd: root }).status, 0);
});

for (const slot of slots.slots) {
  test(`suite ${slot.name}: the file exports its slot and the registry mode, and the host rule for the mode holds`, async () => {
    const suite = (await import(pathToFileURL(path.join(suitesDir, `${slot.name}.suite.mjs`)).href)).default;
    assert.equal(suite.slot, slot.name);
    assert.equal(suite.mode, slot.mode);
    assert.deepEqual(suite.handlers, slot.handlers);
    const results = await runHostCases(suite);
    assert.ok(results.length >= 2);
    for (const item of results) assert.equal(item.status, 'pass', `${item.id}: ${item.message}`);
    if (slot.mode === 'exclusive') assert.ok(results.some((item) => item.id === 'second-claimant-fails'));
    else assert.ok(results.some((item) => item.id === 'second-claimant-accepted'));
  });
}

test('the fake payment plugin passes every payment suite case', async () => {
  const results = await runPluginCases(defineSuite('payment'), paymentDir);
  const names = results.map((item) => item.id);
  assert.ok(names.includes('claims-the-slot') && names.includes('exports-every-handler'));
  assert.ok(names.length >= 6);
  for (const item of results) assert.equal(item.status, 'pass', `${item.id}: ${item.message}`);
});

function copyPayment(edit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'payment-copy-'));
  for (const name of ['plugin.json', 'index.mjs'])
    fs.writeFileSync(path.join(dir, name), edit(name, fs.readFileSync(path.join(paymentDir, name), 'utf8')));
  return dir;
}

test('negative control: a payment plugin without a handler fails exports-every-handler', async () => {
  const dir = copyPayment((name, text) =>
    name === 'index.mjs' ? text.replace('async voidPayment(', 'async notVoidPayment(') : text,
  );
  const results = await runPluginCases(defineSuite('payment'), dir);
  const failed = results.find((item) => item.id === 'exports-every-handler');
  assert.equal(failed.status, 'fail');
  assert.match(failed.message, /voidPayment/);
});

test('negative control: a payment plugin that emits an event with the wrong payload fails the catalog case', async () => {
  const dir = copyPayment((name, text) =>
    name === 'index.mjs'
      ? text.replace(
          "{ session_id: row.session_id, status: 'created' }",
          "{ session_id: row.session_id, status: 'created', extra: true }",
        )
      : text,
  );
  const results = await runPluginCases(defineSuite('payment'), dir);
  assert.equal(results.find((item) => item.id === 'status-changes-emit-catalogued-events').status, 'fail');
});

test('negative control: a plugin that claims a payment slot with the wrong mode is not even loaded', async () => {
  const dir = copyPayment((name, text) =>
    name === 'plugin.json' ? text.replace('"mode": "multi"', '"mode": "exclusive"') : text,
  );
  const results = await runPluginCases(defineSuite('payment'), dir);
  assert.equal(results[0].id, 'loads');
  assert.equal(results[0].status, 'fail');
  assert.match(results[0].message, /has mode "multi" in the registry/);
});

test('fake payment webhook: a signed event changes state once, a duplicate does not, a forged one is refused', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir: paymentDir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  const secret = crypto.randomBytes(24).toString('hex');
  fixture.host.setSecret('fake-payment', 'webhook_secret', secret);
  const created = await fixture.host.callHandler('fake-payment', 'createSession', {
    order_id: 'o9',
    amount: '1000',
    currency: 'USD',
    capture_method: 'automatic',
  });
  const body = JSON.stringify({ id: 'evt-1', session_id: created.session_id, status: 'captured' });
  const signature = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const send = (headers) => fixture.host.deliverWebhook('fake-payment', 'provider', { headers, body });
  const before = fixture.host.emitted.filter((item) => item.name === 'payment.status_changed').length;
  assert.deepEqual(JSON.parse((await send({ 'X-Signature': signature })).body_text), { duplicate: false });
  assert.deepEqual(JSON.parse((await send({ 'X-Signature': signature })).body_text), { duplicate: true });
  assert.equal(fixture.host.emitted.filter((item) => item.name === 'payment.status_changed').length, before + 1);
  const afterEvent = await fixture.host.callHandler('fake-payment', 'getStatus', { session_id: created.session_id });
  assert.equal(afterEvent.status, 'captured');
  assert.equal(afterEvent.captured, '1000', 'a captured event must also set the captured amount');
  assert.equal((await send({ 'X-Signature': 'forged' })).status, 401);
  await assert.rejects(
    () =>
      fixture.host.callHandler('fake-payment', 'refund', {
        session_id: created.session_id,
        amount: '1001',
        refund_key: 'k',
      }),
    (error) => error.code === 'refund_rejected',
  );
  assert.equal(
    (
      await fixture.host.callHandler('fake-payment', 'refund', {
        session_id: created.session_id,
        amount: '1000',
        refund_key: 'k',
      })
    ).refunded,
    '1000',
  );
});

test('fake payment: the provider tokens map onto the contract, and capture then refund checks the captured amount', async () => {
  const fixture = createFixture();
  const loaded = await loadPlugin({ dir: paymentDir, ...fixture });
  assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  const call = (handler, input) => fixture.host.callHandler('fake-payment', handler, input);
  let nextOrder = 1;
  const session = (method = 'automatic') =>
    call('createSession', { order_id: `o${nextOrder++}`, amount: '1000', currency: 'USD', capture_method: method });
  const refused = (code) => (error) => error.code === code;

  const declined = await session();
  assert.deepEqual(await call('authorize', { session_id: declined.session_id, token: 'tok_decline' }), {
    status: 'declined',
    code: 'card_declined',
    redirect_url: null,
  });

  const automatic = await session();
  assert.deepEqual(await call('authorize', { session_id: automatic.session_id, token: 'tok_ok' }), {
    status: 'captured',
    code: null,
    redirect_url: null,
  });
  assert.equal((await call('getStatus', { session_id: automatic.session_id })).captured, '1000');

  const redirected = await session();
  const action = await call('authorize', { session_id: redirected.session_id, token: 'tok_3ds' });
  assert.equal(action.status, 'requires_action');
  assert.equal(action.redirect_url, `/fake-payment/return/${redirected.session_id}`);
  await assert.rejects(() => call('completeAction', { session_id: automatic.session_id }), refused('bad_input'));
  assert.deepEqual(await call('completeAction', { session_id: redirected.session_id }), { status: 'captured' });

  const manual = await session('manual');
  assert.equal((await call('authorize', { session_id: manual.session_id, token: 'tok_ok' })).status, 'authorized');
  await assert.rejects(
    () => call('refund', { session_id: manual.session_id, amount: '1', refund_key: 'm0' }),
    refused('refund_rejected'),
  );
  assert.deepEqual(await call('capture', { session_id: manual.session_id }), { status: 'captured', captured: '1000' });
  await assert.rejects(
    () => call('refund', { session_id: manual.session_id, amount: '1001', refund_key: 'm1' }),
    refused('refund_rejected'),
  );
  assert.deepEqual(await call('refund', { session_id: manual.session_id, amount: '1000', refund_key: 'm2' }), {
    status: 'refunded',
    refunded: '1000',
  });
  assert.equal((await call('getStatus', { session_id: manual.session_id })).status, 'refunded');
});

// A tiny database plugin whose ping tells which connection it was given: no connection 0, pooled false 1, pooled true 2.
const PING_PROBE = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async ping(input) {
    const connection = input.connection;
    return { ok: true, latency_ms: connection === undefined ? 0 : connection.pooled ? 2 : 1 };
  },
};
`;
const connection = (pooled) => ({
  runtime_url: 'postgresql://app_runtime@db.invalid/shop',
  pooled,
  tls_mode: 'verify-full',
});

function pingSuite(stepInput) {
  const base = defineSuite('database');
  const ping = base.shape.handlers.find((handler) => handler.name === 'ping');
  return {
    ...base,
    handlers: ['ping'],
    shape: { ...base.shape, handlers: [ping] },
    cases: [
      {
        id: 'echo',
        summary: 'ping tells which connection it got',
        steps: [{ handler: 'ping', input: stepInput, expect: { output: {} } }],
      },
    ],
    extraCases: [],
  };
}

async function probeLatency(options, stepInput = {}) {
  const dir = makePluginDir({
    manifest: baseManifest({
      name: 'ping-probe',
      type: 'database',
      entry: 'index.mjs',
      slots: [{ slot: 'database', mode: 'exclusive' }],
    }),
    files: { 'index.mjs': PING_PROBE },
  });
  const seen = [];
  const suite = pingSuite(stepInput);
  suite.shape.handlers[0] = { ...suite.shape.handlers[0], output: { ok: 'bool', latency_ms: 'int:0' } };
  const results = await runPluginCases(suite, dir, {
    ...options,
    afterLoad: async (_loaded, fixture) => {
      const original = fixture.host.callHandler.bind(fixture.host);
      fixture.host.callHandler = async (...args) => {
        const out = await original(...args);
        seen.push(out.latency_ms);
        return out;
      };
    },
  });
  return { results, seen };
}

test('inputDefaults are merged under each case input after the shape check', async () => {
  const { results, seen } = await probeLatency({ inputDefaults: { connection: connection(false) } });
  assert.deepEqual(
    results.filter((item) => item.status !== 'pass'),
    [],
  );
  assert.deepEqual(seen, [1]);
});

test('a key the case sets is never overridden by inputDefaults', async () => {
  const { seen } = await probeLatency(
    { inputDefaults: { connection: connection(false) } },
    { connection: connection(true) },
  );
  assert.deepEqual(seen, [2]);
});

test('without inputDefaults the plugin gets exactly the case input', async () => {
  assert.deepEqual((await probeLatency({})).seen, [0]);
  assert.deepEqual((await probeLatency(undefined)).seen, [0]);
  assert.deepEqual((await probeLatency({ inputDefaults: undefined })).seen, [0]);
  assert.deepEqual((await probeLatency({ inputDefaults: {} })).seen, [0]);
});

test('inputDefaults that are not an object throw a TypeError, in both entry points', async () => {
  for (const bad of [null, 'connection', 5, ['x'], true]) {
    await assert.rejects(() => probeLatency({ inputDefaults: bad }), TypeError, String(bad));
    await assert.rejects(
      () => runSlotSuite('database', referenceDir(root, 'database'), { inputDefaults: bad }),
      TypeError,
      String(bad),
    );
  }
});

test('runSlotSuite hands inputDefaults to the plugin cases', async () => {
  const report = await runSlotSuite('database', referenceDir(root, 'database'), {
    inputDefaults: {
      connection: { runtime_url: 'postgresql://app_runtime@db.invalid/shop', pooled: false, tls_mode: 'verify-full' },
    },
  });
  assert.deepEqual(
    report.results.filter((item) => item.status !== 'pass'),
    [],
  );
});

// A database plugin whose ping reports the number its one declared provider host answers.
const FETCH_PROBE = `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async ping(_input, ctx) {
    const answer = await ctx.sdk.network.fetch('https://provider.invalid/ping', { response: 'text' });
    return { ok: answer.status === 200, latency_ms: Number(answer.body_text) };
  },
};
`;

async function probeNetwork(network) {
  const dir = makePluginDir({
    manifest: baseManifest({
      name: 'fetch-probe',
      type: 'database',
      entry: 'index.mjs',
      capabilities: ['network:fetch'],
      network: { domains: ['provider.invalid'] },
      slots: [{ slot: 'database', mode: 'exclusive' }],
    }),
    files: { 'index.mjs': FETCH_PROBE },
  });
  const suite = pingSuite({});
  suite.shape.handlers[0] = { ...suite.shape.handlers[0], output: { ok: 'bool', latency_ms: 'int:0' } };
  const seen = [];
  const results = await runPluginCases(suite, dir, {
    network,
    afterLoad: async (_loaded, fixture) => {
      const original = fixture.host.callHandler.bind(fixture.host);
      fixture.host.callHandler = async (...args) => {
        const out = await original(...args);
        seen.push(out.latency_ms);
        return out;
      };
    },
  });
  return { results, seen };
}

test('the network option routes the plugin fetches of every case to the given fetchImpl', async () => {
  const urls = [];
  const { results, seen } = await probeNetwork({
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response('7', { status: 200 });
    },
  });
  assert.deepEqual(
    results.filter((item) => item.status !== 'pass'),
    [],
  );
  assert.deepEqual(seen, [7]);
  assert.deepEqual(urls, ['https://provider.invalid/ping']);
});

test('a network option that is not a plain object of fetchImpl and allowLoopback throws a TypeError', async () => {
  for (const bad of [null, 'fetch', 5, ['x'], { fetchImpl: 'no' }, { allowLoopback: 'yes' }, { proxy: true }]) {
    await assert.rejects(() => probeNetwork(bad), TypeError, JSON.stringify(bad));
    await assert.rejects(
      () => runSlotSuite('database', referenceDir(root, 'database'), { network: bad }),
      TypeError,
      JSON.stringify(bad),
    );
  }
});

test('shape cases support not_output and any_of branches', async () => {
  const dir = makePluginDir({
    manifest: baseManifest({
      name: 'expect-probe',
      type: 'database',
      entry: 'index.mjs',
      slots: [{ slot: 'database', mode: 'exclusive' }],
    }),
    files: {
      'index.mjs': `export default { async activate() {}, async dispose() {} };
export const handlers = {
  async ping(input) {
    if (input.connection?.local === true) throw Object.assign(new Error('nope'), { code: 'bad_input' });
    return { ok: true, latency_ms: 4 };
  },
};`,
    },
  });
  const base = defineSuite('database');
  const ping = { ...base.shape.handlers.find((h) => h.name === 'ping'), output: { ok: 'bool', latency_ms: 'int:0' } };
  const runCase = (steps) =>
    runPluginCases(
      {
        ...base,
        handlers: ['ping'],
        shape: { ...base.shape, handlers: [ping] },
        cases: [{ id: 'branch-probe', summary: 'checks expect branch variants', steps }],
        extraCases: [],
      },
      dir,
    );

  const ok = await runCase([
    { handler: 'ping', input: {}, expect: { not_output: { ok: false } } },
    {
      handler: 'ping',
      input: {
        connection: {
          runtime_url: 'postgresql://app_runtime@db.invalid/shop',
          pooled: false,
          tls_mode: 'verify-full',
          local: true,
        },
      },
      expect: { any_of: [{ output: { ok: true } }, { error: 'bad_input' }] },
    },
  ]);
  assert.equal(ok.find((item) => item.id === 'case:branch-probe').status, 'pass');

  const badNot = await runCase([{ handler: 'ping', input: {}, expect: { not_output: { ok: true } } }]);
  assert.equal(badNot.find((item) => item.id === 'case:branch-probe').status, 'fail');

  const badAny = await runCase([
    { handler: 'ping', input: {}, expect: { any_of: [{ output: { ok: false } }, { error: 'bad_input' }] } },
  ]);
  assert.equal(badAny.find((item) => item.id === 'case:branch-probe').status, 'fail');
});
