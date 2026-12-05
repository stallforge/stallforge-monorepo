// Real loader, real plugin folders and real module imports; the subscriptions are made by calling subscribe directly because
// the host composition arrives in the next task.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvents, MAX_DEPTH } from '../../src/host/events.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';

const record = (list) => `(globalThis.${list} ??= []).push(`;
const subscriber = { capabilities: ['events:subscribe'], events: { subscribes: ['ping'] } };
const claimant = (extra = {}) => ({
  type: 'event-subscriber',
  slots: [{ slot: 'event-subscriber', mode: 'fan-out' }],
  ...extra,
});
const source = (name, extra) => pluginSource(name, { extra });

async function world(t, plugins) {
  for (const key of ['__pings', '__envelopes', '__order']) delete globalThis[key];
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  for (const p of plugins) await parts.install(p.name, { manifest: p.manifest, source: p.source });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  const isActive = (name) => loader.get(name)?.state === 'active';
  const claimants = (slot) =>
    loader
      .list()
      .filter((p) => p.state === 'active' && (loader.manifestOf(p.name)?.slots ?? []).some((c) => c.slot === slot))
      .map((p) => p.name);
  const events = createEvents({
    call: loader.callHandler,
    manifestOf: loader.manifestOf,
    isActive,
    claimants,
    log: silentLogger,
  });
  return { loader, events };
}
const code = (fn) =>
  Promise.resolve()
    .then(fn)
    .then(
      () => null,
      (error) => error.code,
    );
const good = { session_id: 's1', status: 'captured' };

test('a subscriber gets the payload, an undeclared event or a bad handler name is refused, and a dropped plugin gets nothing', async (t) => {
  const { events } = await world(t, [
    {
      name: 'sub',
      manifest: subscriber,
      source: source('sub', `onPing: async (p) => { ${record('__pings')}p); return null; },`),
    },
  ]);
  assert.equal(events.subscribe('sub', 'ping', 'onPing'), null);
  assert.equal(events.subscribe('sub', 'ping', 'onPing'), null);
  assert.equal(events.subscriptions().length, 1);
  assert.deepEqual(await events.emit('core', 'ping', { n: 1 }), { delivered: 1 });
  assert.deepEqual(globalThis.__pings, [{ n: 1 }]);
  assert.equal(await code(() => events.subscribe('sub', 'other', 'onPing')), 'event_not_declared');
  assert.equal(await code(() => events.subscribe('sub', 'ping', 'not a name')), 'bad_input');
  assert.equal(await code(() => events.subscribe('sub', 'Bad Name', 'onPing')), 'bad_input');
  events.drop('sub');
  assert.deepEqual(await events.emit('core', 'ping', { n: 2 }), { delivered: 0 });
});

test('every catalogued event reaches a subscriber-slot plugin as an envelope, an uncatalogued one only when it asked for it', async (t) => {
  const handle = `handleEvent: async (e) => { ${record('__envelopes')}e); return { handled: true }; },`;
  const { events } = await world(t, [
    { name: 'listener', manifest: claimant(), source: source('listener', handle) },
    { name: 'picky', manifest: claimant({ events: { subscribes: ['ping'] } }), source: source('picky', handle) },
  ]);
  assert.deepEqual(await events.emit('payments', 'payment.status_changed', good), { delivered: 2 });
  assert.equal(globalThis.__envelopes.length, 2);
  const [envelope] = globalThis.__envelopes;
  assert.deepEqual(Object.keys(envelope).sort(), ['emitted_at', 'name', 'payload', 'source']);
  assert.deepEqual([envelope.name, envelope.payload, envelope.source], ['payment.status_changed', good, 'payments']);
  assert.ok(!Number.isNaN(Date.parse(envelope.emitted_at)));
  globalThis.__envelopes.length = 0;
  assert.deepEqual(await events.emit('core', 'ping', { n: 1 }), { delivered: 1 });
  assert.equal(globalThis.__envelopes.length, 1);
  assert.deepEqual(await events.emit('core', 'something.else', null), { delivered: 0 });
  for (const name of ['payment.refunded', 'payment.dispute_opened'])
    assert.equal(
      (
        await events.emit(
          'core',
          name,
          name === 'payment.refunded' ? { session_id: 's', refund_key: 'r', amount: '5' } : { session_id: 's' },
        )
      ).delivered,
      2,
    );
});

test('a catalogued payload that does not match its schema is refused and delivered to nobody', async (t) => {
  const { events } = await world(t, [
    {
      name: 'listener',
      manifest: claimant(),
      source: source(
        'listener',
        `handleEvent: async (e) => { ${record('__envelopes')}e); return { handled: true }; },`,
      ),
    },
  ]);
  for (const payload of [
    { session_id: 's1' },
    { session_id: 's1', status: 'nope' },
    { session_id: 's1', status: 'captured', extra: 1 },
    null,
  ]) {
    assert.equal(
      await code(() => events.emit('core', 'payment.status_changed', payload)),
      'bad_input',
      JSON.stringify(payload),
    );
  }
  assert.equal(
    await code(() => events.emit('core', 'payment.refunded', { session_id: 's', refund_key: 'r', amount: 5 })),
    'bad_input',
  );
  assert.equal(globalThis.__envelopes, undefined);
});

test('plain data and the money and date rules apply to every payload, and the emitter is not told about failures', async (t) => {
  const { events } = await world(t, [
    { name: 'bad', manifest: subscriber, source: source('bad', "onPing: async () => { throw new Error('boom'); },") },
    {
      name: 'good',
      manifest: subscriber,
      source: source('good', `onPing: async (p) => { ${record('__pings')}p); return null; },`),
    },
  ]);
  events.subscribe('bad', 'ping', 'onPing');
  events.subscribe('good', 'ping', 'onPing');
  assert.deepEqual(await events.emit('core', 'ping', { n: 1 }), { delivered: 1 });
  assert.equal(globalThis.__pings.length, 1);
  assert.equal(await code(() => events.emit('core', 'ping', { f: () => 1 })), 'not_plain');
  assert.equal(await code(() => events.emit('core', 'ping', { total: 5 })), 'bad_input');
  assert.equal(await code(() => events.emit('core', 'ping', { created_at: 'soon' })), 'bad_input');
  assert.equal(await code(() => events.emit('core', 'Not Valid', null)), 'bad_input');
});

test('a slot claimant never receives its own emission, an inactive subscriber is skipped, and the record keeps copies of the last events', async (t) => {
  const { loader, events } = await world(t, [
    {
      name: 'self',
      manifest: claimant(),
      source: source('self', `handleEvent: async (e) => { ${record('__envelopes')}e); return { handled: true }; },`),
    },
    {
      name: 'sub',
      manifest: subscriber,
      source: source('sub', `onPing: async (p) => { ${record('__pings')}p); return null; },`),
    },
  ]);
  events.subscribe('sub', 'ping', 'onPing');
  assert.deepEqual(await events.emit('self', 'payment.status_changed', good), { delivered: 0 });
  await loader.deactivate('sub', { reason: 'operator' });
  assert.deepEqual(await events.emit('core', 'ping', { n: 1 }), { delivered: 0 });
  const kept = events.emitted();
  assert.deepEqual(
    kept.map((e) => [e.source, e.name]),
    [
      ['self', 'payment.status_changed'],
      ['core', 'ping'],
    ],
  );
  kept[0].payload.status = 'changed';
  assert.equal(events.emitted()[0].payload.status, 'captured');
  assert.equal(MAX_DEPTH, 4);
});
