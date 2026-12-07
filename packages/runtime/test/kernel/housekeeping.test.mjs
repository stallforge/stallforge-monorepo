import assert from 'node:assert/strict';
import test from 'node:test';
import { createWriteGate } from '../../src/gate/gate.mjs';
import { createBackground } from '../../src/kernel/background.mjs';
import { createServices } from '../../src/kernel/services.mjs';
import { openSqliteStore } from '../outbox/helpers.mjs';

const DAY = 86_400_000;
const START = Date.parse('2030-01-01T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

async function addStore(store, tenant, shop) {
  await store.run('INSERT INTO tenants (id, name, status, created_at) VALUES (?, ?, ?, ?)', [
    tenant,
    tenant,
    'active',
    iso(START - 400 * DAY),
  ]);
  await store.run('INSERT INTO stores (id, tenant_id, name, status, created_at) VALUES (?, ?, ?, ?, ?)', [
    shop,
    tenant,
    shop,
    'active',
    iso(START - 400 * DAY),
  ]);
}

async function open(t, config = {}) {
  const store = await openSqliteStore(t);
  await addStore(store, 't1', 's1');
  await addStore(store, 't2', 's2');
  const box = { now: START };
  const services = createServices({
    store,
    config,
    gate: createWriteGate({ drainMs: 500 }),
    clock: () => new Date(box.now),
  });
  return { store, services, box, advance: (ms) => (box.now += ms) };
}

const insertOutbox = (store, scope, id, status, ageDays) =>
  store.run(
    `INSERT INTO event_outbox (id, tenant_id, store_id, entity_type, entity_id, entity_version, name, source, payload_json,
       status, attempts, available_at, created_at, done_at) VALUES (?, ?, ?, 'event', ?, 1, 'demo.event', 'demo', '{}', ?, 0, ?, ?, ?)`,
    [
      id,
      scope.tenant,
      scope.store,
      id,
      status,
      iso(START - ageDays * DAY),
      iso(START - ageDays * DAY),
      status === 'done' ? iso(START - ageDays * DAY) : null,
    ],
  );

const idsOf = async (store, table) => (await store.all(`SELECT id FROM ${table} ORDER BY id`)).map((row) => row.id);

test('outbox rows that are done wait 7 days; pending and dead rows are never pruned', async (t) => {
  const { store, services } = await open(t);
  const scope = { tenant: 't1', store: 's1' };
  await insertOutbox(store, scope, 'done-8d', 'done', 8);
  await insertOutbox(store, scope, 'done-6d', 'done', 6);
  await insertOutbox(store, scope, 'pending-30d', 'pending', 30);
  await insertOutbox(store, scope, 'dead-30d', 'dead', 30);
  for (const [subscriber, ageDays] of [
    ['a', 8],
    ['b', 6],
  ]) {
    await store.run(
      'INSERT INTO processed_events (tenant_id, store_id, subscriber, event_id, processed_at) VALUES (?, ?, ?, ?, ?)',
      ['t1', 's1', subscriber, `e-${subscriber}`, iso(START - ageDays * DAY)],
    );
  }
  await services.housekeeping.outboxPrune();
  assert.deepEqual(await idsOf(store, 'event_outbox'), ['dead-30d', 'done-6d', 'pending-30d']);
  const seen = await store.all('SELECT subscriber FROM processed_events');
  assert.deepEqual(
    seen.map((row) => row.subscriber),
    ['b'],
  );
});

test('the outbox window follows the housekeeping setting', async (t) => {
  const { store, services } = await open(t, { housekeepingOutboxDays: 3 });
  const scope = { tenant: 't1', store: 's1' };
  await insertOutbox(store, scope, 'done-4d', 'done', 4);
  await insertOutbox(store, scope, 'done-2d', 'done', 2);
  await services.housekeeping.outboxPrune();
  assert.deepEqual(await idsOf(store, 'event_outbox'), ['done-2d']);
});

const insertIdempotency = (store, scope, key, ageDays) =>
  store.run(
    `INSERT INTO idempotency_keys (tenant_id, store_id, caller, route, idem_key, request_hash, state, claim_id, result_json,
       started_at, completed_at, expires_at) VALUES (?, ?, 'a1', 'POST /x', ?, 'h', 'completed', 'c', '{"status":200}', ?, ?, ?)`,
    [
      scope.tenant,
      scope.store,
      key,
      iso(START - ageDays * DAY),
      iso(START - ageDays * DAY),
      iso(START - ageDays * DAY + DAY),
    ],
  );

test('idempotency rows are purged 7 days after completion in every store scope', async (t) => {
  const { store, services } = await open(t);
  for (const scope of [
    { tenant: 't1', store: 's1' },
    { tenant: 't2', store: 's2' },
  ]) {
    await insertIdempotency(store, scope, 'old', 8);
    await insertIdempotency(store, scope, 'recent', 2);
  }
  await services.housekeeping.idempotencyPurge();
  const rows = await store.all('SELECT tenant_id, idem_key FROM idempotency_keys ORDER BY tenant_id, idem_key');
  assert.deepEqual(
    rows.map((row) => `${row.tenant_id}:${row.idem_key}`),
    ['t1:recent', 't2:recent'],
  );
});

test('housekeeping never touches the audit log, identities, settings or plugin tables', async (t) => {
  const { store, services } = await open(t);
  const old = iso(START - 400 * DAY);
  await store.run(
    `INSERT INTO audit_log (id, occurred_at, actor_type, actor_id, action, target, tenant_id, store_id, outcome, details_json, request_id)
     VALUES ('au1', ?, 'staff', 'x', 'demo.act', NULL, NULL, NULL, 'success', '{}', NULL)`,
    [old],
  );
  await store.run(
    `INSERT INTO identities (id, email, email_normalized, email_verified, display_name, actor_type, status, auth_epoch, created_at, updated_at)
     VALUES ('id1', 'a@example.invalid', 'a@example.invalid', 1, 'A', 'staff', 'active', 1, ?, ?)`,
    [old, old],
  );
  await store.run(
    `INSERT INTO settings (id, scope_key, tenant_id, store_id, owner, setting_key, value_json, version, updated_at, updated_by)
     VALUES ('se1', 'platform', NULL, NULL, 'core', 'demo.key', '"v"', 1, ?, NULL)`,
    [old],
  );
  await insertOutbox(store, { tenant: 't1', store: 's1' }, 'done-400d', 'done', 400);
  for (const fn of Object.values(services.housekeeping)) await fn();
  assert.deepEqual(await idsOf(store, 'audit_log'), ['au1']);
  assert.deepEqual(await idsOf(store, 'identities'), ['id1']);
  assert.deepEqual(await idsOf(store, 'settings'), ['se1']);
  const left = await store.all("SELECT id FROM event_outbox WHERE name = 'demo.event'");
  assert.deepEqual(left, [], 'the operational table was pruned');
});

test('the housekeeping functions are a closed list', async (t) => {
  const { services } = await open(t);
  const expected = [
    'cacheInvalidationPrune',
    'customerSessionsPurge',
    'housekeepingRun',
    'idempotencyPurge',
    'inboundPurge',
    'jobTickPrune',
    'outboxPrune',
  ];
  assert.deepEqual(Object.keys(services.housekeeping).sort(), expected);
});

const runRows = (store) =>
  store.all(
    "SELECT tenant_id, store_id, payload_json FROM event_outbox WHERE name = 'housekeeping.run' ORDER BY tenant_id",
  );

test('housekeeping.run goes to every store scope once per interval and never to the platform scope', async (t) => {
  const { store, services, advance } = await open(t);
  assert.equal(await services.housekeeping.housekeepingRun(), 2);
  const rows = await runRows(store);
  assert.deepEqual(
    rows.map((row) => [row.tenant_id, row.store_id]),
    [
      ['t1', 's1'],
      ['t2', 's2'],
    ],
  );
  assert.deepEqual(JSON.parse(rows[0].payload_json), { at: iso(START) });

  assert.equal(await services.housekeeping.housekeepingRun(), 0);
  advance(59 * 60_000);
  assert.equal(await services.housekeeping.housekeepingRun(), 0);
  advance(2 * 60_000);
  assert.equal(await services.housekeeping.housekeepingRun(), 2);
  assert.equal((await runRows(store)).length, 4);
});

test('the run interval follows the housekeeping setting', async (t) => {
  const { services, advance } = await open(t, { housekeepingRunMinutes: 5 });
  assert.equal(await services.housekeeping.housekeepingRun(), 2);
  advance(4 * 60_000);
  assert.equal(await services.housekeeping.housekeepingRun(), 0);
  advance(2 * 60_000);
  assert.equal(await services.housekeeping.housekeepingRun(), 2);
});

test('housekeeping.run is not sent when another process won the job tick', async (t) => {
  const { store, services } = await open(t);
  services.jobTicks.claim = async () => false;
  assert.equal(await services.housekeeping.housekeepingRun(), 0);
  assert.equal((await runRows(store)).length, 0);
});

test('the background loop runs every housekeeping function, including one added later', async () => {
  const counts = { a: 0, b: 0, later: 0 };
  const services = {
    relay: { tick: async () => {}, start() {}, stop: async () => {} },
    sharedCache: { stop: async () => {} },
    housekeeping: {
      a: async () => (counts.a += 1),
      b: async () => (counts.b += 1),
    },
  };
  const background = createBackground({
    services,
    store: { kind: 'sqlite' },
    config: { backgroundMs: 5 },
    gate: { isHeld: () => false },
  });
  const until = async (done) => {
    for (let i = 0; i < 200 && !done(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.ok(done());
  };
  background.start();
  await until(() => counts.a > 0 && counts.b > 0);
  services.housekeeping.later = async () => (counts.later += 1);
  await until(() => counts.later > 0);
  await background.stop();
});
