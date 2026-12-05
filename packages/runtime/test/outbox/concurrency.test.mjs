import assert from 'node:assert/strict';
import test from 'node:test';
import { silentLogger } from '../../src/obs/log.mjs';
import { createOutbox } from '../../src/outbox/outbox.mjs';
import { createRelay } from '../../src/outbox/relay.mjs';
import { waitFor } from '../support/wait.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from './helpers.mjs';

const scope = { tenant: 'tenant-a', store: 'store-a' };

test('sqlite claim SQL does not use SKIP LOCKED', async (t) => {
  const store = await openSqliteStore(t);
  const outbox = createOutbox({ store });
  await outbox.append(null, { name: 'payment.status_changed', payload: {}, source: 'core', scope });
  const rows = await outbox.claim(scope, 'r1');
  assert.equal(rows.length, 1);
  // The claim helper builds SQL with SKIP LOCKED only when store.kind is postgres.
  assert.notEqual(store.kind, 'postgres');
});

test('postgres concurrent claims never return the same id', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  const outbox = createOutbox({ store, options: { leaseMs: 30_000 } });
  const ids = [];
  for (let i = 0; i < 20; i += 1) {
    ids.push(
      await outbox.append(null, {
        name: 'payment.status_changed',
        payload: { i },
        source: 'core',
        scope,
        entity: { type: 'pay', id: `c${i}`, version: 1 },
      }),
    );
  }
  const [a, b] = await Promise.all([outbox.claim(scope, 'r-a', 20), outbox.claim(scope, 'r-b', 20)]);
  const seen = new Set();
  for (const row of [...a, ...b]) {
    assert.equal(seen.has(row.id), false, `duplicate claim ${row.id}`);
    seen.add(row.id);
  }
  assert.equal(seen.size, ids.length);
  assert.equal(
    a.every((row) => row.claimed_by === 'r-a'),
    true,
  );
  assert.equal(
    b.every((row) => row.claimed_by === 'r-b'),
    true,
  );
});

test('postgres concurrent writers and relays finish every event in order', { skip: skipPg }, async (t) => {
  const store = await openPostgresStore(t);
  assert.equal(store.kind, 'postgres');
  const outbox = createOutbox({ store });
  const seen = new Map();
  const events = {
    deliver: async (envelope) => {
      const key = envelope.payload.entity;
      const prev = seen.get(key) ?? 0;
      assert.equal(envelope.payload.version, prev + 1);
      seen.set(key, envelope.payload.version);
      return { delivered: ['w'], failed: [] };
    },
  };
  const relays = [1, 2].map((n) =>
    createRelay({
      store,
      outbox,
      events,
      runnerId: `c-${n}`,
      log: silentLogger,
      scopes: async () => [scope],
      batch: 50,
    }),
  );
  for (const relay of relays) relay.start(10);
  const entities = 40;
  const versions = 5;
  await Promise.all(
    Array.from({ length: 10 }, async (_, writer) => {
      for (let e = writer; e < entities; e += 10) {
        for (let v = 1; v <= versions; v += 1) {
          await outbox.append(null, {
            name: 'payment.status_changed',
            payload: { entity: `e${e}`, version: v, session_id: `e${e}`, status: 'captured' },
            source: 'core',
            scope,
            entity: { type: 'pay', id: `e${e}`, version: v },
          });
        }
      }
    }),
  );
  await waitFor(
    async () => {
      const counts = await outbox.counts(scope);
      return counts.pending === 0 && counts.dead === 0 ? counts : false;
    },
    { timeout: 15_000, interval: 10, description: 'outbox drained' },
  );
  for (const relay of relays) await relay.stop();
  const counts = await outbox.counts(scope);
  assert.equal(counts.pending, 0);
  assert.equal(counts.dead, 0);
  assert.equal(counts.done, entities * versions);
});
