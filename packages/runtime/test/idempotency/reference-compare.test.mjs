import assert from 'node:assert/strict';
import test from 'node:test';
import { createIdempotencyStore } from '#contracts/src/idempotency/reference.mjs';
import { createIdempotency } from '../../src/idempotency/store.mjs';
import { openPostgresStore, openSqliteStore, skipPg } from './helpers.mjs';

const scopeParts = { tenant: 't', store: 's', caller: 'c', route: 'POST /r' };

test('sqlite matches contracts idempotency reference kinds', async (t) => {
  let now = 1_000_000;
  const ref = createIdempotencyStore({ now: () => now, ttlMs: 86_400_000, inFlightTimeoutMs: 300_000 });
  const store = await openSqliteStore(t);
  const table = createIdempotency({
    store,
    scope: () => ({ tenant: 't', store: 's' }),
    clock: () => new Date(now),
    ttlMs: 86_400_000,
    staleMs: 300_000,
  });

  const script = [
    { op: 'begin', key: 'k', hash: 'h1', expect: 'proceed', follow: 'complete' },
    { op: 'begin', key: 'k', hash: 'h1', expect: 'replay' },
    { op: 'begin', key: 'k', hash: 'h2', expect: 'reuse' },
    { op: 'begin', key: 'k2', hash: 'h1', expect: 'proceed', follow: 'leave' },
    { op: 'begin', key: 'k2', hash: 'h1', expect: 'in_flight' },
    { op: 'jump', ms: 301_000 },
    { op: 'begin', key: 'k2', hash: 'h1', expect: 'proceed', follow: 'complete' },
    { op: 'begin', key: 'k3', hash: 'h1', expect: 'proceed', follow: 'complete' },
    { op: 'jump', ms: 86_400_001 },
    { op: 'begin', key: 'k3', hash: 'h1', expect: 'proceed', follow: 'complete' },
  ];

  for (const step of script) {
    if (step.op === 'jump') {
      now += step.ms;
      continue;
    }
    const refOut = ref.begin({ scope: scopeParts, key: step.key, hash: step.hash });
    assert.equal(refOut.kind, step.expect, `ref ${JSON.stringify(step)}`);
    if (refOut.kind === 'proceed' && step.follow === 'complete') {
      ref.complete({ scope: scopeParts, key: step.key, response: { status: 200, body: { ok: true } } });
    }

    let tableKind;
    try {
      const out = await table.begin({
        key: step.key,
        method: 'POST',
        route: '/r',
        actor: { id: 'c' },
        bodyHash: step.hash,
      });
      if (out.replay) tableKind = 'replay';
      else {
        tableKind = 'proceed';
        if (step.follow === 'complete') await out.complete({ status: 200, body: { ok: true } });
      }
    } catch (error) {
      tableKind =
        error.code === 'idempotency_in_flight'
          ? 'in_flight'
          : error.code === 'idempotency_key_reuse'
            ? 'reuse'
            : 'error';
    }
    assert.equal(tableKind, step.expect, `table ${JSON.stringify(step)}`);
  }
});

test('postgres matches contracts idempotency reference kinds', { skip: skipPg }, async (t) => {
  const now = 1_000_000;
  const store = await openPostgresStore(t);
  const table = createIdempotency({
    store,
    scope: () => ({ tenant: 't', store: 's' }),
    clock: () => new Date(now),
  });
  const first = await table.begin({
    key: 'k',
    method: 'POST',
    route: '/r',
    actor: { id: 'c' },
    bodyHash: 'h1',
  });
  await first.complete({ status: 200, body: { ok: true } });
  const replay = await table.begin({
    key: 'k',
    method: 'POST',
    route: '/r',
    actor: { id: 'c' },
    bodyHash: 'h1',
  });
  assert.ok(replay.replay);
});
