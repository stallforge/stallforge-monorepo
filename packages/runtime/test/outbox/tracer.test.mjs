import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvents } from '../../src/host/events.mjs';
import { silentLogger } from '../../src/obs/log.mjs';
import { runScoped } from '../../src/tenancy/scope.mjs';
import { makeParts, pluginSource } from '../loader/helpers.mjs';
import { makeOutbox, makeRelay, openStores, skipPg } from './helpers.mjs';

const scope = { tenant: 'tenant-a', store: 'store-a' };

async function withSubscriber(t, outbox) {
  for (const key of ['__envelopes']) delete globalThis[key];
  const parts = await makeParts({ dormancy: 'off' });
  t.after(() => parts.close());
  await parts.install('watcher', {
    manifest: {
      type: 'event-subscriber',
      slots: [{ slot: 'event-subscriber', mode: 'fan-out' }],
      capabilities: ['events:subscribe'],
      events: { subscribes: ['payment.status_changed'] },
    },
    source: pluginSource('watcher', {
      extra: `handleEvent: async (envelope) => { (globalThis.__envelopes ??= []).push(envelope); return { handled: true }; },`,
    }),
  });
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
    outbox,
    scope: () => scope,
  });
  return { events, loader };
}

for (const engine of ['sqlite', 'postgres']) {
  test(`${engine}: emit inside a scoped transaction commits with data and the relay delivers once`, {
    skip: engine === 'postgres' ? skipPg : false,
  }, async (t) => {
    const stores = await openStores(t);
    const store = engine === 'sqlite' ? stores.sqlite : stores.postgres;
    const outbox = makeOutbox(store);
    const { events } = await withSubscriber(t, outbox);
    const relay = makeRelay({ store, outbox, events, scopes: async () => [scope] });
    const payload = { session_id: 's1', status: 'captured' };

    await runScoped(store, scope, async (tx) => {
      await tx.exec(`CREATE TABLE IF NOT EXISTS tracer_note (id TEXT PRIMARY KEY, note TEXT NOT NULL)`);
      await tx.run('INSERT INTO tracer_note (id, note) VALUES (?, ?)', ['n1', 'hello']);
      await events.emit('core', 'payment.status_changed', payload, { tx, scope });
    });

    const pending = await outbox.counts(scope);
    assert.equal(pending.pending, 1);

    const first = await relay.tick();
    assert.equal(first.claimed, 1);
    assert.equal(first.done, 1);
    assert.equal(globalThis.__envelopes?.length, 1);
    assert.equal(globalThis.__envelopes[0].name, 'payment.status_changed');
    assert.equal(globalThis.__envelopes[0].payload.session_id, 's1');
    assert.ok(globalThis.__envelopes[0].emitted_at);

    const second = await relay.tick();
    assert.equal(second.claimed, 0);
    assert.equal(await outbox.counts(scope).then((c) => c.done), 1);
  });

  test(`${engine}: a thrown error rolls back both the data write and the outbox row`, {
    skip: engine === 'postgres' ? skipPg : false,
  }, async (t) => {
    const stores = await openStores(t);
    const store = engine === 'sqlite' ? stores.sqlite : stores.postgres;
    const outbox = makeOutbox(store);
    const { events } = await withSubscriber(t, outbox);

    await assert.rejects(() =>
      runScoped(store, scope, async (tx) => {
        await tx.exec(`CREATE TABLE IF NOT EXISTS tracer_note (id TEXT PRIMARY KEY, note TEXT NOT NULL)`);
        await tx.run('INSERT INTO tracer_note (id, note) VALUES (?, ?)', ['n2', 'bye']);
        await events.emit(
          'core',
          'payment.status_changed',
          { session_id: 's2', status: 'captured' },
          {
            tx,
            scope,
          },
        );
        throw new Error('boom');
      }),
    );

    assert.equal(await outbox.counts(scope).then((c) => c.pending + c.done + c.dead), 0);
    const row = await store.get('SELECT id FROM tracer_note WHERE id = ?', ['n2']).catch(() => null);
    assert.equal(row, null);
  });
}

test('without an outbox, createEvents still fans out in process', async (t) => {
  const { events } = await withSubscriber(t, null);
  const result = await events.emit('core', 'payment.status_changed', {
    session_id: 's3',
    status: 'captured',
  });
  assert.equal(result.delivered, 1);
  assert.equal(globalThis.__envelopes?.length, 1);
});
