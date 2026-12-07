import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, test } from 'node:test';
import eventCatalog from '#contracts/event-catalog.json' with { type: 'json' };
import type { Plain } from '#sdk';
import { handlers } from '../src/index.ts';
import {
  ALLOW_LISTS,
  deliverDue,
  fanOut,
  MAX_ATTEMPTS,
  purgeDeliveries,
  RETRY_DELAYS_MINUTES,
  SUBSCRIBED_EVENTS,
} from '../src/pipeline.ts';
import { memorySdk, seedEndpoint } from './support/memory-sdk.ts';

function callReq(overrides: Record<string, Plain> = {}): Record<string, Plain> {
  return {
    method: 'POST',
    path: '/deliveries',
    params: {},
    query: {},
    headers: { 'idempotency-key': 'k1' },
    body: null,
    ...overrides,
  };
}

describe('retry schedule, dead-letter, blocking, and rotation expiry', () => {
  test('retry delays sum between 1320 and 1500 minutes over 8 total attempts', () => {
    const sum = RETRY_DELAYS_MINUTES.reduce((acc, n) => acc + n, 0);
    assert.deepEqual([...RETRY_DELAYS_MINUTES], [1, 5, 15, 60, 180, 360, 720]);
    assert.equal(MAX_ATTEMPTS, 8);
    assert.ok(sum >= 1320 && sum <= 1500, `unexpected sum ${sum}`);
  });

  test('eight failing attempts follow the schedule, then dead-letter, disable once, and hold backlog', async () => {
    const m = memorySdk({ secrets: { signing_secret: 'sec-1' }, network: 'always-500' });
    const ep = await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    let clock = new Date('2026-12-07T10:00:00.000Z');
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, clock);
    await fanOut(m.sdk, 'order.placed', { order_id: 'o2' }, new Date(clock.getTime() + 999_999_999));

    for (let n = 1; n <= MAX_ATTEMPTS; n += 1) {
      await deliverDue(m.sdk, clock);
      const row = (await m.rows('webhook_deliveries')).find((r) => r.sequence_number === 1);
      assert.ok(row);
      assert.equal(row.attempt, n);
      assert.equal(row.last_status_code, 500);
      assert.equal(row.last_error, 'http_500');
      assert.equal(String(row.last_error).includes('secret-echo'), false);
      if (n < MAX_ATTEMPTS) {
        assert.equal(row.status, 'retry');
        const due = Date.parse(String(row.next_attempt_at)) - clock.getTime();
        assert.equal(due, RETRY_DELAYS_MINUTES[n - 1] * 60_000);
        clock = new Date(Date.parse(String(row.next_attempt_at)));
      }
    }

    const finished = (await m.rows('webhook_deliveries')).find((r) => r.sequence_number === 1);
    assert.equal(finished?.status, 'dead_letter');
    assert.equal(finished?.next_attempt_at, null);
    assert.ok(typeof finished?.finished_at === 'string');

    const storedEp = (await m.rows('webhook_endpoints')).find((r) => r.id === ep.id);
    assert.equal(storedEp?.active, false);
    assert.equal(storedEp?.disabled_reason, 'delivery_dead_lettered');
    assert.ok(typeof storedEp?.disabled_at === 'string');

    assert.deepEqual(m.emitted, [
      {
        name: 'webhook.endpoint_disabled',
        payload: { endpoint_id: ep.id, reason: 'delivery_dead_lettered' },
      },
    ]);
    assert.equal(m.audit.filter((entry) => entry.action === 'webhook.endpoint_disabled').length, 1);

    await deliverDue(m.sdk, new Date(clock.getTime() + 1_000_000_000));
    const held = (await m.rows('webhook_deliveries')).find((r) => r.sequence_number === 2);
    assert.equal(held?.status, 'held');
    assert.equal(held?.next_attempt_at, null);
  });

  test('3xx redirects are never followed and retry, and timeouts or failures retry', async () => {
    const m = memorySdk({
      secrets: { signing_secret: 'sec-1' },
      network: [
        { status: 302, headers: { location: 'https://127.0.0.1/evil' }, body_text: '' },
        { throws: { code: 'network_timeout' } },
        { throws: { code: 'network_failed' } },
        { status: 204, headers: {}, body_text: '' },
      ],
    });
    await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    let clock = new Date('2026-12-07T10:00:00.000Z');
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, clock);

    await deliverDue(m.sdk, clock);
    assert.equal(m.fetched.length, 1);
    let row = (await m.rows('webhook_deliveries'))[0];
    assert.equal(row.status, 'retry');
    assert.equal(row.last_error, 'http_302');

    clock = new Date(Date.parse(String(row.next_attempt_at)));
    await deliverDue(m.sdk, clock);
    row = (await m.rows('webhook_deliveries'))[0];
    assert.equal(row.status, 'retry');
    assert.equal(row.last_error, 'network_timeout');

    clock = new Date(Date.parse(String(row.next_attempt_at)));
    await deliverDue(m.sdk, clock);
    row = (await m.rows('webhook_deliveries'))[0];
    assert.equal(row.status, 'retry');
    assert.equal(row.last_error, 'network_failed');

    clock = new Date(Date.parse(String(row.next_attempt_at)));
    await deliverDue(m.sdk, clock);
    row = (await m.rows('webhook_deliveries'))[0];
    assert.equal(row.status, 'delivered');
  });

  test('host refusals block immediately without retries and disable the endpoint', async () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ code: 'network_address_denied' }, 'network_address_denied', 'address_denied'],
      [{ code: 'network_domain_denied' }, 'network_domain_denied', 'domain_denied'],
      [{ code: 'bad_url' }, 'bad_url', 'bad_url'],
    ];

    for (const [err, expectedError, expectedReason] of cases) {
      const m = memorySdk({
        secrets: { signing_secret: 'sec-1' },
        network: [{ throws: err as { code: string } }],
      });
      const ep = await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
      const now = new Date('2026-12-07T10:00:00.000Z');
      await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, now);
      await deliverDue(m.sdk, now);

      const row = (await m.rows('webhook_deliveries'))[0];
      assert.equal(row.status, 'blocked');
      assert.equal(row.attempt, 1);
      assert.equal(row.last_error, expectedError);
      assert.equal(row.next_attempt_at, null);

      const storedEp = (await m.rows('webhook_endpoints')).find((r) => r.id === ep.id);
      assert.equal(storedEp?.active, false);
      assert.equal(storedEp?.disabled_reason, expectedReason);
      assert.deepEqual(m.emitted, [
        { name: 'webhook.endpoint_disabled', payload: { endpoint_id: ep.id, reason: expectedReason } },
      ]);
    }
  });

  test('expired previous_valid_until omits previous secret signature and deleted endpoint cancels delivery', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const m = memorySdk({
      secrets: { signing_secret: 'cur-sec', signing_secret_previous: 'old-sec' },
      settings: { previous_valid_until: '2026-12-07T11:00:00.000Z' },
      network: [{ status: 200, headers: {}, body_text: '' }],
    });
    const ep = await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, now);
    await deliverDue(m.sdk, now);

    const sig = String(m.fetched[0].init.headers?.['Webhook-Signature']);
    const ts = String(m.fetched[0].init.headers?.['Webhook-Timestamp']);
    const body = String(m.fetched[0].init.body);
    assert.equal(sig.includes(','), false);
    assert.equal(sig, `v1=${createHmac('sha256', 'cur-sec').update(`${ts}.${body}`).digest('hex')}`);

    await fanOut(m.sdk, 'order.placed', { order_id: 'o2' }, now);
    await m.sdk.data.delete({ table: 'webhook_endpoints', id: ep.id });
    await deliverDue(m.sdk, now);
    const canceled = (await m.rows('webhook_deliveries')).find((r) => r.sequence_number === 2);
    assert.equal(canceled?.status, 'canceled');
    assert.ok(typeof canceled?.finished_at === 'string');
  });
});

describe('delivery routes, replay, purge, and catalog consistency', () => {
  test('listDeliveries filters, sorts newest first, and paginates by cursor', async () => {
    const m = memorySdk({
      secrets: { signing_secret: 'sec-1' },
      network: [{ status: 200, headers: {}, body_text: '' }],
    });
    const ep1 = await seedEndpoint(m, { url: 'https://ep1.example.test/in', event_types: ['order.placed'] });
    const ep2 = await seedEndpoint(m, { url: 'https://ep2.example.test/in', event_types: ['order.placed'] });

    const now = new Date('2026-12-07T10:00:00.000Z');
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, now);
    await fanOut(m.sdk, 'order.placed', { order_id: 'o2' }, now);

    const p1 = (await handlers.listDeliveries(
      callReq({ method: 'GET', query: { endpoint_id: ep1.id, limit: '1' } }),
      m.ctx,
    )) as { status: number; body: { items: Record<string, unknown>[]; next_cursor: string | null } };
    assert.equal(p1.status, 200);
    assert.equal(p1.body.items.length, 1);
    assert.ok(typeof p1.body.next_cursor === 'string');
    assert.equal(p1.body.items[0].endpoint_id, ep1.id);
    assert.equal(p1.body.items[0].sequence_number, 2);

    const p2 = (await handlers.listDeliveries(
      callReq({ method: 'GET', query: { endpoint_id: ep1.id, limit: '1', cursor: p1.body.next_cursor } }),
      m.ctx,
    )) as { status: number; body: { items: Record<string, unknown>[]; next_cursor: string | null } };
    assert.equal(p2.body.items.length, 1);
    assert.equal(p2.body.items[0].sequence_number, 1);
    assert.equal(p2.body.next_cursor, null);

    const ep2List = (await handlers.listDeliveries(
      callReq({ method: 'GET', query: { endpoint_id: ep2.id, status: 'pending' } }),
      m.ctx,
    )) as { body: { items: Record<string, unknown>[] } };
    assert.equal(ep2List.body.items.length, 2);
  });

  test('replayDelivery clones finished rows with new replay_n and sequence_number, handles concurrency, and blocks invalid states', async () => {
    const m = memorySdk({
      secrets: { signing_secret: 'sec-1' },
      network: [{ status: 200, headers: {}, body_text: '' }],
    });
    const ep = await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    const now = new Date('2026-12-07T10:00:00.000Z');
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, now);
    const pendingRow = (await m.rows('webhook_deliveries'))[0];

    await assert.rejects(handlers.replayDelivery(callReq({ params: { id: pendingRow.id } }), m.ctx), {
      code: 'conflict',
    });

    await deliverDue(m.sdk, now);

    const [r1, r2] = (await Promise.all([
      handlers.replayDelivery(callReq({ params: { id: pendingRow.id } }), m.ctx),
      handlers.replayDelivery(callReq({ params: { id: pendingRow.id } }), m.ctx),
    ])) as { status: number; body: { delivery: Record<string, unknown> } }[];

    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    const replayNs = [r1.body.delivery.replay_n, r2.body.delivery.replay_n].sort();
    assert.deepEqual(replayNs, [1, 2]);
    assert.ok(Number(r1.body.delivery.sequence_number) > Number(pendingRow.sequence_number));
    assert.ok(Number(r2.body.delivery.sequence_number) > Number(pendingRow.sequence_number));
    assert.notEqual(r1.body.delivery.sequence_number, r2.body.delivery.sequence_number);

    const originalAfter = await m.sdk.data.get({ table: 'webhook_deliveries', id: pendingRow.id });
    assert.equal(originalAfter.status, 'delivered');
    assert.equal(originalAfter.replay_n, 0);

    await m.sdk.data.update({
      table: 'webhook_endpoints',
      id: ep.id,
      expected_version: ep.version,
      patch: { active: false, disabled_at: now.toISOString(), disabled_reason: 'manual' },
    });
    await assert.rejects(handlers.replayDelivery(callReq({ params: { id: pendingRow.id } }), m.ctx), {
      code: 'conflict',
    });
  });

  test('purgeDeliveries deletes finished rows older than retention_days and preserves recent or pending rows', async () => {
    const m = memorySdk({ settings: { retention_days: 7 } });
    const ep = await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    const now = new Date('2026-12-10T00:00:00.000Z');
    const oldTime = '2026-12-01T00:00:00.000Z';
    const freshTime = '2026-12-08T00:00:00.000Z';

    for (const [idx, status, finishedAt] of [
      [1, 'delivered', oldTime],
      [2, 'dead_letter', oldTime],
      [3, 'blocked', oldTime],
      [4, 'canceled', oldTime],
      [5, 'delivered', freshTime],
      [6, 'pending', null],
    ] as const) {
      await m.sdk.data.insert({
        table: 'webhook_deliveries',
        row: {
          endpoint_id: ep.id,
          event_key: `ek_${idx}`,
          replay_n: 0,
          event_type: 'order.placed',
          event_time: oldTime,
          payload: { order_id: `o_${idx}` },
          sequence_number: idx,
          status,
          attempt: 1,
          next_attempt_at: status === 'pending' ? oldTime : null,
          last_status_code: null,
          last_error: null,
          finished_at: finishedAt,
        },
      });
    }

    const counts = await purgeDeliveries(m.sdk, now);
    assert.deepEqual(counts, { delivered: 1, dead_letter: 1, blocked: 1, canceled: 1 });
    const remaining = await m.rows('webhook_deliveries');
    assert.deepEqual(remaining.map((r) => r.sequence_number).sort(), [5, 6]);
  });

  test('ALLOW_LISTS and SUBSCRIBED_EVENTS match event-catalog schemas', () => {
    const byName = new Map(
      eventCatalog.events.map((event) => [
        event.name,
        event.payload_schema as { properties?: Record<string, unknown> },
      ]),
    );

    assert.ok(byName.has('webhook.endpoint_disabled'));
    for (const eventName of SUBSCRIBED_EVENTS) {
      assert.ok(byName.has(eventName), `missing subscribed event ${eventName} in catalog`);
      assert.ok(eventName in ALLOW_LISTS, `missing allow-list for ${eventName}`);
    }
    for (const [eventName, fields] of Object.entries(ALLOW_LISTS)) {
      const schema = byName.get(eventName);
      assert.ok(schema, `missing allow-listed event ${eventName} in catalog`);
      const props = schema.properties ?? {};
      for (const field of fields) {
        assert.ok(field in props, `allow-listed field ${eventName}.${field} missing from catalog schema`);
      }
    }
  });
});
