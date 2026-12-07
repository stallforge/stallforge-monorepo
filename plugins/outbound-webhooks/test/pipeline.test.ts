import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, test } from 'node:test';
import plugin, { handlers } from '../src/index.ts';
import { ALLOW_LISTS, deliverDue, fanOut, nextSequence, SUBSCRIBED_EVENTS } from '../src/pipeline.ts';
import { memorySdk, seedEndpoint } from './support/memory-sdk.ts';

const SECRET = 'test-only-signing-secret';
const PREV_SECRET = 'test-only-previous-secret';

describe('outbound fan-out and signed delivery', () => {
  test('activate subscribes to all declared events and delivers one signed POST', async () => {
    const m = memorySdk({
      secrets: { signing_secret: SECRET },
      settings: { envelope_tenant_id: 'ten_1', envelope_store_id: 'sto_1' },
      network: [{ status: 200, headers: {}, body_text: 'ok' }],
    });
    await plugin.activate(m.ctx);
    assert.deepEqual(
      m.subscribed.map((item) => item.name),
      [...SUBSCRIBED_EVENTS],
    );

    await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    const fanOutResult = await handlers.onEvent_order_placed({ order_id: 'o1' }, m.ctx);
    assert.deepEqual(fanOutResult, { created: 1 });

    const before = await m.rows('webhook_deliveries');
    assert.equal(before.length, 1);
    assert.equal(before[0].status, 'pending');
    assert.equal(before[0].sequence_number, 1);
    assert.equal(before[0].event_type, 'order.placed');
    assert.deepEqual(before[0].payload, { order_id: 'o1' });
    assert.equal(before[0].replay_n, 0);

    await handlers.deliverJob(null, m.ctx);
    assert.equal(m.fetched.length, 1);

    const call = m.fetched[0];
    assert.equal(call.url, 'https://hooks.example.test/in');
    assert.equal(call.init.method, 'POST');
    const headers = call.init.headers ?? {};
    assert.ok(String(headers['Webhook-Id']).startsWith('evt_'));
    assert.equal(headers['Webhook-Delivery'], before[0].id);
    const ts = headers['Webhook-Timestamp'];
    assert.ok(/^\d+$/.test(String(ts)));

    const body = String(call.init.body);
    const envelope = JSON.parse(body);
    assert.equal(envelope.id, headers['Webhook-Id']);
    assert.equal(envelope.type, 'order.placed');
    assert.deepEqual(envelope.data, { order_id: 'o1' });
    assert.equal(envelope.tenant_id, 'ten_1');
    assert.equal(envelope.store_id, 'sto_1');
    assert.equal(envelope.api_version, '1');
    assert.equal(envelope.sequence_number, 1);

    const expected = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
    assert.equal(headers['Webhook-Signature'], `v1=${expected}`);

    const after = await m.rows('webhook_deliveries');
    assert.equal(after[0].status, 'delivered');
    assert.equal(after[0].last_status_code, 200);
    assert.ok(typeof after[0].finished_at === 'string');
  });

  test('re-running the same event inserts nothing and burns no sequence number', async () => {
    const m = memorySdk({ secrets: { signing_secret: SECRET } });
    const ep = await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    assert.deepEqual(await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }), { created: 1 });
    assert.deepEqual(await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }), { created: 0 });
    assert.equal((await m.rows('webhook_deliveries')).length, 1);
    assert.equal(await nextSequence(m.sdk, ep.id), 2);
  });

  test('payload fields outside the allow-list are stripped from stored row and sent body', async () => {
    const m = memorySdk({
      secrets: { signing_secret: SECRET },
      network: [{ status: 204, headers: {}, body_text: '' }],
    });
    await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1', customer_email: 'secret@example.test', total: '999' });

    const stored = (await m.rows('webhook_deliveries'))[0];
    assert.deepEqual(stored.payload, { order_id: 'o1' });
    assert.ok(ALLOW_LISTS['order.placed'].includes('order_id'));

    await deliverDue(m.sdk);
    const envelope = JSON.parse(String(m.fetched[0].init.body));
    assert.deepEqual(envelope.data, { order_id: 'o1' });
    assert.equal('customer_email' in envelope.data, false);
    assert.equal('total' in envelope.data, false);
  });

  test('signature header adds previous secret during overlap window', async () => {
    const now = new Date('2026-12-07T12:00:00.000Z');
    const m = memorySdk({
      secrets: { signing_secret: SECRET, signing_secret_previous: PREV_SECRET },
      settings: { previous_valid_until: '2026-12-07T13:00:00.000Z' },
      network: [{ status: 200, headers: {}, body_text: '' }],
    });
    await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['payment.refunded'] });
    await fanOut(m.sdk, 'payment.refunded', { session_id: 's1', refund_key: 'rk1', amount: '500' }, now);
    await deliverDue(m.sdk, now);

    const call = m.fetched[0];
    const ts = call.init.headers?.['Webhook-Timestamp'];
    const body = String(call.init.body);
    const h1 = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
    const h2 = createHmac('sha256', PREV_SECRET).update(`${ts}.${body}`).digest('hex');
    assert.equal(call.init.headers?.['Webhook-Signature'], `v1=${h1},v1=${h2}`);
  });

  test('two endpoints keep independent sequence counters', async () => {
    const m = memorySdk({ secrets: { signing_secret: SECRET } });
    const ep1 = await seedEndpoint(m, { url: 'https://hooks-a.example.test/in', event_types: ['order.placed'] });
    const ep2 = await seedEndpoint(m, {
      url: 'https://hooks-b.example.test/in',
      event_types: ['order.placed', 'payment.dispute_opened'],
    });

    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' });
    await fanOut(m.sdk, 'payment.dispute_opened', { session_id: 'ps1' });

    const rows = await m.rows('webhook_deliveries');
    const for1 = rows.filter((r) => r.endpoint_id === ep1.id).map((r) => r.sequence_number);
    const for2 = rows.filter((r) => r.endpoint_id === ep2.id).map((r) => r.sequence_number);
    assert.deepEqual(for1, [1]);
    assert.deepEqual(for2, [1, 2]);
  });

  test('unset signing secret sends nothing, keeps attempt 0, and sets last_error', async () => {
    const m = memorySdk({ secrets: {} });
    await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    const now = new Date('2026-12-07T12:00:00.000Z');
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, now);

    await deliverDue(m.sdk, now);

    assert.equal(m.fetched.length, 0);
    const row = (await m.rows('webhook_deliveries'))[0];
    assert.equal(row.status, 'pending');
    assert.equal(row.attempt, 0);
    assert.equal(row.last_error, 'signing_secret_not_set');
    assert.equal(Date.parse(String(row.next_attempt_at)) - now.getTime(), 5 * 60_000);
  });

  test('concurrent deliverDue calls claim each row once and send only one POST', async () => {
    const m = memorySdk({
      secrets: { signing_secret: SECRET },
      network: [{ status: 200, headers: {}, body_text: '' }],
    });
    await seedEndpoint(m, { url: 'https://hooks.example.test/in', event_types: ['order.placed'] });
    const now = new Date('2026-12-07T12:00:00.000Z');
    await fanOut(m.sdk, 'order.placed', { order_id: 'o1' }, now);

    const [r1, r2] = await Promise.all([deliverDue(m.sdk, now), deliverDue(m.sdk, now)]);
    assert.equal(m.fetched.length, 1);
    assert.equal(r1.attempted + r2.attempted, 1);
  });
});
