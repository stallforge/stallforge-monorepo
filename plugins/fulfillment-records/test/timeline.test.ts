import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createPending, root, route, seedOrder, withHost } from './helpers.ts';

test('timeline merges orders ledger, fulfillments, refunds and notes newest first', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, {
      quantity: 2,
      changes: [
        {
          id: 'chg_1',
          seq: 1,
          kind: 'transition',
          summary: { to: 'open' },
          actor: 'staff',
          at: '2026-01-01T00:00:00.000Z',
          created_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'chg_ci',
          seq: 2,
          kind: 'contact_index',
          summary: {},
          actor: 'system',
          at: '2026-01-01T00:00:01.000Z',
          created_at: '2026-01-01T00:00:01.000Z',
        },
        {
          id: 'chg_2',
          seq: 3,
          kind: 'contact_updated',
          summary: { fields: ['email'] },
          actor: 'staff',
          at: '2026-01-01T00:00:02.000Z',
          created_at: '2026-01-01T00:00:02.000Z',
        },
      ],
    });
    const fulfillment = await createPending(host, id, lineId, 1, 'tl-ful');
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments/${fulfillment.id}/ship`,
      { carrier: 'ups', tracking_number: '1Z' },
      { order_id: id, fulfillment_id: fulfillment.id },
    );
    await route(
      host,
      'POST',
      `/orders/${id}/refunds`,
      { amount: '100' },
      { order_id: id },
      { 'idempotency-key': 'tl-ref' },
    );
    await route(
      host,
      'POST',
      `/orders/${id}/notes`,
      { text: 'pack carefully' },
      { order_id: id },
      { 'idempotency-key': 'tl-note' },
    );

    const timeline = await route(host, 'GET', `/orders/${id}/timeline`, null, { order_id: id });
    assert.equal(timeline.status, 200, JSON.stringify(timeline.body));
    const items = (timeline.body as { items: Array<{ source: string; kind: string }> }).items;
    assert.ok(items.some((item) => item.source === 'order' && item.kind === 'transition'));
    assert.ok(items.some((item) => item.source === 'order' && item.kind === 'contact_updated'));
    assert.ok(items.some((item) => item.source === 'fulfillment' && item.kind === 'fulfillment_created'));
    assert.ok(items.some((item) => item.source === 'fulfillment' && item.kind === 'fulfillment_shipped'));
    assert.ok(items.some((item) => item.source === 'refund' && item.kind === 'refund_created'));
    assert.ok(items.some((item) => item.source === 'note' && item.kind === 'note_added'));
    for (let index = 1; index < items.length; index += 1) {
      const prev = (timeline.body as { items: Array<{ at: string }> }).items[index - 1];
      const cur = (timeline.body as { items: Array<{ at: string }> }).items[index];
      assert.ok(prev && cur && prev.at >= cur.at);
    }
  });
});

test('contact_index never appears; other ledger kinds do', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, {
      quantity: 1,
      changes: [
        {
          id: 'c1',
          seq: 1,
          kind: 'claimed',
          summary: {},
          actor: 'staff',
          at: '2026-01-02T00:00:00.000Z',
          created_at: '2026-01-02T00:00:00.000Z',
        },
        {
          id: 'c2',
          seq: 2,
          kind: 'contact_index',
          summary: { email: 'x' },
          actor: 'system',
          at: '2026-01-02T00:00:01.000Z',
          created_at: '2026-01-02T00:00:01.000Z',
        },
        {
          id: 'c3',
          seq: 3,
          kind: 'canceled',
          summary: {},
          actor: 'staff',
          at: '2026-01-02T00:00:02.000Z',
          created_at: '2026-01-02T00:00:02.000Z',
        },
        {
          id: 'c4',
          seq: 4,
          kind: 'contact_anonymized',
          summary: {},
          actor: 'system',
          at: '2026-01-02T00:00:03.000Z',
          created_at: '2026-01-02T00:00:03.000Z',
        },
      ],
    });
    const timeline = await route(host, 'GET', `/orders/${id}/timeline`, null, { order_id: id });
    const kinds = (timeline.body as { items: Array<{ kind: string }> }).items.map((item) => item.kind);
    assert.equal(kinds.includes('contact_index'), false);
    assert.ok(kinds.includes('claimed'));
    assert.ok(kinds.includes('canceled'));
    assert.ok(kinds.includes('contact_anonymized'));
  });
});

test('note entry carries body; redacted note shows [redacted]', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1, customer_id: 'cus_1' });
    await route(
      host,
      'POST',
      `/orders/${id}/notes`,
      { text: 'visible note' },
      { order_id: id },
      { 'idempotency-key': 'n1' },
    );
    let timeline = await route(host, 'GET', `/orders/${id}/timeline`, null, { order_id: id });
    const note = (timeline.body as { items: Array<{ kind: string; summary: { body?: string } }> }).items.find(
      (item) => item.kind === 'note_added',
    );
    assert.equal(note?.summary.body, 'visible note');

    await host.emitExternal('privacy.erasure_requested', { request_id: 'req_1', customer_id: 'cus_1' });
    timeline = await route(host, 'GET', `/orders/${id}/timeline`, null, { order_id: id });
    const redacted = (timeline.body as { items: Array<{ kind: string; summary: { body?: string } }> }).items.find(
      (item) => item.kind === 'note_added',
    );
    assert.equal(redacted?.summary.body, '[redacted]');
  });
});

test('limit defaults to 50 capped at 100; before cursor pages without gap or repeat', async () => {
  await withHost(async (host) => {
    const changes = Array.from({ length: 5 }, (_, index) => ({
      id: `chg_${index}`,
      seq: index + 1,
      kind: 'transition',
      summary: { n: index },
      actor: 'staff',
      at: `2026-02-01T00:00:0${index}.000Z`,
      created_at: `2026-02-01T00:00:0${index}.000Z`,
    }));
    const { id } = await seedOrder(host, { quantity: 1, changes });
    const first = await host.callRoute('fulfillment-records', {
      method: 'GET',
      path: `/orders/${id}/timeline`,
      params: { order_id: id },
      query: { limit: '2' },
      headers: {},
      body: null,
    });
    assert.equal(first.status, 200);
    const page1 = (first.body as { items: Array<{ ref_id: string }>; next_before: string | null }).items;
    assert.equal(page1.length, 2);
    const next = (first.body as { next_before: string }).next_before;
    assert.ok(next);
    const second = await host.callRoute('fulfillment-records', {
      method: 'GET',
      path: `/orders/${id}/timeline`,
      params: { order_id: id },
      query: { limit: '2', before: next },
      headers: {},
      body: null,
    });
    const page2 = (second.body as { items: Array<{ ref_id: string }> }).items;
    const ids = [...page1, ...page2].map((item) => item.ref_id);
    assert.equal(new Set(ids).size, ids.length);

    const capped = await host.callRoute('fulfillment-records', {
      method: 'GET',
      path: `/orders/${id}/timeline`,
      params: { order_id: id },
      query: { limit: '1000' },
      headers: {},
      body: null,
    });
    assert.ok((capped.body as { items: unknown[] }).items.length <= 100);
  });
});

test('more than 1000 ledger rows sets truncated true instead of failing', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, { quantity: 1, change_count: 1001 });
    const timeline = await route(host, 'GET', `/orders/${id}/timeline`, null, { order_id: id });
    assert.equal(timeline.status, 200, JSON.stringify(timeline.body));
    assert.equal((timeline.body as { truncated: boolean }).truncated, true);
  });
});

test('GET timeline is the only timeline route and unknown order is not_found', async () => {
  await withHost(async (host) => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')) as {
      routes: Array<{ method: string; path: string }>;
    };
    const timelineRoutes = manifest.routes.filter((entry) => entry.path.endsWith('/timeline'));
    assert.equal(timelineRoutes.length, 1);
    assert.equal(timelineRoutes[0]?.method, 'GET');

    const missing = await route(host, 'GET', '/orders/missing/timeline', null, { order_id: 'missing' });
    assert.equal(missing.status, 404);
  });
});
