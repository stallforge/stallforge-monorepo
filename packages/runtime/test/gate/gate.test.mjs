import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { defineRoute } from '../../src/http/route.mjs';
import { call, makeLayer } from '../http/helpers.mjs';

const write = (path, over = {}) =>
  defineRoute({
    method: 'POST',
    path,
    stages: ['system'],
    policy: { public: true, reason: 'health: gate test write' },
    idempotency: 'none',
    schema: { body: { type: 'object', additionalProperties: false, properties: {} } },
    handler: async () => ({ status: 204 }),
    ...over,
  });

const read = defineRoute({
  method: 'GET',
  path: '/read',
  stages: ['system'],
  policy: { public: true, reason: 'health: gate test read' },
  handler: async () => ({ body: { ok: true } }),
});

test('a hold refuses every write method with 503 and retry-after; reads pass; release restores writes', async () => {
  const gate = createWriteGate({ retryAfterSeconds: 3 });
  const { layer } = makeLayer(
    [
      read,
      write('/post'),
      write('/put', { method: 'PUT' }),
      write('/patch', { method: 'PATCH' }),
      write('/delete', { method: 'DELETE', schema: undefined }),
    ],
    { gate },
  );
  const release = gate.hold('maintenance', { exemptible: true });
  for (const [method, path] of [
    ['POST', '/post'],
    ['PUT', '/put'],
    ['PATCH', '/patch'],
    ['DELETE', '/delete'],
  ]) {
    const answered = await call(layer, method, path, { body: {} });
    assert.equal(answered.status, 503, method);
    assert.equal(answered.headers.get('retry-after'), '3');
    assert.equal(answered.json.error.details.gate, 'closed');
    assert.equal(answered.json.error.details.reason, 'maintenance');
  }
  assert.equal((await call(layer, 'GET', '/read')).status, 200);
  release();
  assert.equal((await call(layer, 'POST', '/post', { body: {} })).status, 204);
});

test('the refusal happens before the body is read', async () => {
  const gate = createWriteGate();
  let handled = false;
  const route = write('/slow', {
    handler: async () => {
      handled = true;
      return { status: 204 };
    },
  });
  const { layer } = makeLayer([route], { gate });
  gate.hold('swap');
  let pulled = 0;
  const stream = new Readable({
    read() {
      pulled += 1;
    },
  });
  const response = await Promise.race([
    layer.fetch(
      new Request('http://localhost/slow', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: stream,
        duplex: 'half',
      }),
    ),
    new Promise((_, reject) => setTimeout(() => reject(new Error('handler waited on the body')), 200)),
  ]);
  assert.equal(response.status, 503);
  assert.equal(handled, false);
  stream.destroy?.();
  assert.ok(pulled <= 1, 'a probe read is fine; the handler must not wait on the body');
});

test('holds of one reason are counted; release twice is harmless; invalid reasons throw; status lists holds', () => {
  const gate = createWriteGate({ now: () => Date.parse('2026-01-01T00:00:00.000Z') });
  assert.throws(() => gate.hold('Bad'), /lower case/);
  const a = gate.hold('swap');
  const b = gate.hold('swap');
  assert.equal(gate.status().writes, 'refused');
  assert.deepEqual(gate.status().holds, [{ reason: 'swap', since: '2026-01-01T00:00:00.000Z' }]);
  a();
  assert.equal(gate.isHeld(), true);
  b();
  b();
  assert.equal(gate.isHeld(), false);
  gate.assertWritable();
  gate.hold('cutover');
  assert.throws(
    () => gate.assertWritable(),
    (error) => error.details.reason === 'cutover',
  );
});

test('gateExempt writes pass a maintenance hold but not a swap or cutover hold', async () => {
  const gate = createWriteGate();
  const exempt = write('/exempt', { gateExempt: true });
  const { layer } = makeLayer([exempt], { gate });
  const releaseMaintenance = gate.hold('maintenance', { exemptible: true });
  assert.equal((await call(layer, 'POST', '/exempt', { body: {} })).status, 204);
  releaseMaintenance();
  const releaseSwap = gate.hold('swap');
  assert.equal((await call(layer, 'POST', '/exempt', { body: {} })).status, 503);
  releaseSwap();
  gate.hold('cutover');
  assert.equal((await call(layer, 'POST', '/exempt', { body: {} })).status, 503);
});

test('drain waits for in-flight counted requests and drainables, not for later or exempt work', async () => {
  const gate = createWriteGate({ drainMs: 50 });
  const releaseToken = gate.admit({ method: 'POST', gateExempt: false });
  assert.equal(gate.inFlight(), 1);
  gate.admit({ method: 'POST', gateExempt: true });
  assert.equal(gate.inFlight(), 1);
  let finished = false;
  gate.addDrainable(
    'slow',
    () =>
      new Promise((resolve) =>
        setTimeout(() => {
          finished = true;
          resolve();
        }, 20),
      ),
  );
  const draining = gate.drain({ timeoutMs: 200 });
  const late = gate.admit({ method: 'POST', gateExempt: false });
  releaseToken();
  const result = await draining;
  assert.equal(result.ok, true);
  assert.equal(finished, true);
  assert.equal(gate.inFlight(), 1);
  late();
  const hold = gate.admit({ method: 'POST', gateExempt: false });
  const timed = await gate.drain({ timeoutMs: 30 });
  hold();
  assert.equal(timed.ok, false);
  assert.ok(timed.inFlight >= 1);
  gate.addDrainable('boom', async () => {
    throw new Error('nope');
  });
  assert.equal((await gate.drain({ timeoutMs: 100 })).ok, true);
});
