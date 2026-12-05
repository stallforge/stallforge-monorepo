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
import { defineSuite, runHostCases, runPluginCases } from '../src/slot-suite.mjs';
import { createFixture } from '../src/testkit.mjs';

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

test('a slot whose handler shape is not written reports not run, never pass', async () => {
  const pending = slots.slots.filter((slot) => slot.handlers === null);
  assert.equal(pending.length, 19);
  for (const slot of pending) {
    const results = await runPluginCases(defineSuite(slot.name), paymentDir);
    assert.deepEqual(
      results.map((item) => item.status),
      ['not_run'],
      slot.name,
    );
    assert.match(results[0].message, /shape pending/);
  }
});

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
  const session = (method = 'automatic') =>
    call('createSession', { order_id: 'o1', amount: '1000', currency: 'USD', capture_method: method });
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
