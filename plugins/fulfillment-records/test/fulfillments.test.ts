import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stubDir = path.join(root, 'test/support/orders-stub');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    const stub = await host.load(stubDir);
    assert.equal(stub.state, 'active', stub.errors.join('; '));
    const loaded = await host.load(root);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function seedOrder(host: Host, overrides: Record<string, unknown> = {}): Promise<{ id: string; lineId: string }> {
  const lineId = typeof overrides.line_id === 'string' ? overrides.line_id : 'line_1';
  const result = (await host.callHandler('orders', 'seedOrder', {
    id: overrides.id ?? `ord_${Math.random().toString(36).slice(2, 10)}`,
    state: overrides.state ?? 'open',
    payment_state: overrides.payment_state ?? 'authorized',
    fulfillment_state: overrides.fulfillment_state ?? 'unfulfilled',
    currency: overrides.currency ?? 'USD',
    customer_id: overrides.customer_id ?? null,
    lines: overrides.lines ?? [
      { id: lineId, variant_id: 'var_1', sku: 'SKU-1', title: 'Widget', quantity: overrides.quantity ?? 5 },
    ],
    changes: overrides.changes ?? [],
    errors: overrides.errors ?? null,
    cancel_result: overrides.cancel_result ?? null,
    refund_result: overrides.refund_result ?? null,
    contact_result: overrides.contact_result ?? null,
  })) as { id: string };
  return { id: result.id, lineId };
}

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
  headers: Record<string, string> = {},
) =>
  host.callRoute('fulfillment-records', {
    method,
    path: pathName,
    params,
    query: {},
    headers,
    body,
  });

test('manifest check: plugin loads active next to the stub orders plugin', async () => {
  await withHost(async () => {
    // withHost already asserts both plugins load active
  });
});

test('POST create fulfillment returns 201 with line, quantity, location and carrier fields', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 3 });
    const created = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      {
        items: [{ order_line_id: lineId, quantity: 2 }],
        location_id: 'loc_main',
        shipping_method: 'standard',
        carrier: 'manual',
      },
      { order_id: id },
      { 'idempotency-key': 'create-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const body = created.body as {
      id: string;
      status: string;
      lines: Array<{ order_line_id: string; quantity: number }>;
      location_id: string;
      shipping_method: string;
      carrier: string;
    };
    assert.equal(body.status, 'pending');
    assert.equal(body.lines[0]?.order_line_id, lineId);
    assert.equal(body.lines[0]?.quantity, 2);
    assert.equal(body.location_id, 'loc_main');
    assert.equal(body.shipping_method, 'standard');
    assert.equal(body.carrier, 'manual');
  });
});

test('two partial fulfillments succeed; a third over_fulfillment fails; counters read 5 of 5', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 5 });
    const first = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 2 }] },
      { order_id: id },
      { 'idempotency-key': 'part-1' },
    );
    assert.equal(first.status, 201);
    const second = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 3 }] },
      { order_id: id },
      { 'idempotency-key': 'part-2' },
    );
    assert.equal(second.status, 201);
    const third = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'part-3' },
    );
    assert.equal(third.status, 409);
    assert.equal(
      (third.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'over_fulfillment',
    );

    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    assert.equal(listed.status, 200);
    const lines = (listed.body as { lines: Array<{ ordered_qty: number; fulfilled_qty: number }> }).lines;
    assert.equal(lines[0]?.ordered_qty, 5);
    assert.equal(lines[0]?.fulfilled_qty, 5);
  });
});

test('ordered quantity 3, request quantity 4 is over_fulfillment and writes no fulfillment row', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 3 });
    const result = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 4 }] },
      { order_id: id },
      { 'idempotency-key': 'over-1' },
    );
    assert.equal(result.status, 409);
    assert.equal(
      (result.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'over_fulfillment',
    );
    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    assert.equal((listed.body as { items: unknown[] }).items.length, 0);
  });
});

test('multi-line request where the second line is over-quantity writes nothing for the first line', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, {
      lines: [
        { id: 'line_a', variant_id: 'v1', sku: 'A', title: 'A', quantity: 2 },
        { id: 'line_b', variant_id: 'v2', sku: 'B', title: 'B', quantity: 1 },
      ],
    });
    const result = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      {
        items: [
          { order_line_id: 'line_a', quantity: 1 },
          { order_line_id: 'line_b', quantity: 2 },
        ],
      },
      { order_id: id },
      { 'idempotency-key': 'multi-over' },
    );
    assert.equal(result.status, 409);
    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    assert.equal((listed.body as { items: unknown[] }).items.length, 0);
    const lines = (listed.body as { lines: Array<{ order_line_id: string; fulfilled_qty: number }> }).lines;
    for (const line of lines) assert.equal(line.fulfilled_qty, 0);
  });
});

test('ten concurrent quantity-1 requests on ordered quantity 5 end with five 201 and five over_fulfillment', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 5 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        route(
          host,
          'POST',
          `/orders/${id}/fulfillments`,
          { items: [{ order_line_id: lineId, quantity: 1 }] },
          { order_id: id },
          { 'idempotency-key': `race-${index}` },
        ),
      ),
    );
    const created = results.filter((result) => result.status === 201);
    const conflicts = results.filter((result) => result.status === 409);
    assert.equal(created.length, 5, JSON.stringify(results.map((r) => r.status)));
    assert.equal(conflicts.length, 5);
    for (const conflict of conflicts) {
      assert.equal(
        (conflict.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
        'over_fulfillment',
      );
    }
    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    const lines = (listed.body as { lines: Array<{ fulfilled_qty: number }> }).lines;
    assert.equal(lines[0]?.fulfilled_qty, 5);
  });
});

test('same Idempotency-Key twice returns the same fulfillment id with replayed true', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 3 });
    const first = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'replay-key' },
    );
    assert.equal(first.status, 201);
    const firstId = (first.body as { id: string }).id;

    const second = await host.callHandler('fulfillment-records', 'createFulfillment', {
      method: 'POST',
      path: `/orders/${id}/fulfillments`,
      params: { order_id: id },
      query: {},
      headers: { 'idempotency-key': 'replay-key' },
      body: { items: [{ order_line_id: lineId, quantity: 1 }] },
      tenant: 't1',
      store: 's1',
    });
    assert.equal((second as { status: number }).status, 200);
    const body = (second as { body: { id: string; replayed?: boolean } }).body;
    assert.equal(body.id, firstId);
    assert.equal(body.replayed, true);

    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    const lines = (listed.body as { lines: Array<{ fulfilled_qty: number }> }).lines;
    assert.equal(lines[0]?.fulfilled_qty, 1);
  });
});

test('unknown order line is line_not_found; non-open order is order_not_fulfillable; unknown order is not_found', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 2 });
    const missingLine = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: 'missing', quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'bad-line' },
    );
    assert.equal(missingLine.status, 400);
    assert.equal(
      (missingLine.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'line_not_found',
    );

    for (const state of ['draft', 'pending', 'canceled', 'completed']) {
      const seeded = await seedOrder(host, { state, quantity: 2, id: `ord_${state}` });
      const blocked = await route(
        host,
        'POST',
        `/orders/${seeded.id}/fulfillments`,
        { items: [{ order_line_id: seeded.lineId, quantity: 1 }] },
        { order_id: seeded.id },
        { 'idempotency-key': `state-${state}` },
      );
      assert.equal(blocked.status, 409, state);
      assert.equal(
        (blocked.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
        'order_not_fulfillable',
      );
    }

    const unknown = await route(
      host,
      'POST',
      '/orders/missing/fulfillments',
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: 'missing' },
      { 'idempotency-key': 'missing-order' },
    );
    assert.equal(unknown.status, 404);
  });
});

test('duplicate line, bad quantity, too many items, unknown body key, missing Idempotency-Key are bad_input', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 5 });
    const cases: Array<{ body: unknown; headers?: Record<string, string>; expectCode?: string }> = [
      {
        body: {
          items: [
            { order_line_id: lineId, quantity: 1 },
            { order_line_id: lineId, quantity: 1 },
          ],
        },
        headers: { 'idempotency-key': 'dup' },
      },
      { body: { items: [{ order_line_id: lineId, quantity: 0 }] }, headers: { 'idempotency-key': 'zero' } },
      { body: { items: [{ order_line_id: lineId, quantity: -1 }] }, headers: { 'idempotency-key': 'neg' } },
      { body: { items: [{ order_line_id: lineId, quantity: 1.5 }] }, headers: { 'idempotency-key': 'float' } },
      {
        body: {
          items: Array.from({ length: 21 }, (_, i) => ({ order_line_id: `l${i}`, quantity: 1 })),
        },
        headers: { 'idempotency-key': 'too-many' },
      },
      {
        body: { items: [{ order_line_id: lineId, quantity: 1 }], extra: true },
        headers: { 'idempotency-key': 'extra' },
      },
      { body: { items: [{ order_line_id: lineId, quantity: 1 }] }, headers: {}, expectCode: 'idempotency_key_missing' },
    ];
    for (const [index, entry] of cases.entries()) {
      const result = await route(
        host,
        'POST',
        `/orders/${id}/fulfillments`,
        entry.body,
        { order_id: id },
        entry.headers ?? {},
      );
      assert.equal(result.status, 400, `case ${index}`);
      const code = (result.body as { error?: { code?: string } }).error?.code;
      assert.equal(code, entry.expectCode ?? 'bad_input', `case ${index}`);
    }
  });
});

test('GET lists fulfillments newest first with lines summary of ordered and fulfilled quantity', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 5 });
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'list-1' },
    );
    await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 2 }] },
      { order_id: id },
      { 'idempotency-key': 'list-2' },
    );
    const listed = await route(host, 'GET', `/orders/${id}/fulfillments`, null, { order_id: id });
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<{ id: string; created_at: string }> }).items;
    assert.equal(items.length, 2);
    assert.ok(items[0] && items[1] && items[0].created_at >= items[1].created_at);
    const lines = (listed.body as { lines: Array<{ ordered_qty: number; fulfilled_qty: number }> }).lines;
    assert.equal(lines[0]?.ordered_qty, 5);
    assert.equal(lines[0]?.fulfilled_qty, 3);
  });
});

test('while an order_holds row exists, creating a fulfillment fails with order_canceling', async () => {
  await withHost(async (host) => {
    const { id, lineId } = await seedOrder(host, { quantity: 3 });
    const fakeHost = (
      host as Host & { host: { invoke: (plugin: string, method: string, args: unknown[]) => Promise<unknown> } }
    ).host;
    await fakeHost.invoke('fulfillment-records', 'data.insert', [
      { table: 'order_holds', row: { order_id: id, reason: 'canceling' } },
    ]);
    const result = await route(
      host,
      'POST',
      `/orders/${id}/fulfillments`,
      { items: [{ order_line_id: lineId, quantity: 1 }] },
      { order_id: id },
      { 'idempotency-key': 'held-order' },
    );
    assert.equal(result.status, 409);
    assert.equal(
      (result.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'order_canceling',
    );
  });
});
