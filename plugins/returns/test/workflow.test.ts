import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersStubDir = path.join(root, 'test/support/orders-stub');
const inventoryStubDir = path.join(root, 'test/support/inventory-stub');
const invoicingDir = path.resolve(root, '../invoicing');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  runJob: (plugin: string, id: string) => Promise<unknown>;
};

const numberSeries = [
  {
    name: 'invoice',
    prefix: 'INV-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store' as const,
  },
  {
    name: 'credit_note',
    prefix: 'CN-',
    include_year: false,
    pad_width: 6,
    start: 1,
    scope_level: 'store' as const,
  },
];

const address = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  company: null,
  line1: '1 Analytical Engine Way',
  line2: null,
  city: 'London',
  region: null,
  postal_code: 'SW1A 1AA',
  country: 'GB',
};

async function withHost(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create({ numberSeries })) as Host;
  try {
    const orders = await host.load(ordersStubDir);
    assert.equal(orders.state, 'active', orders.errors.join('; '));
    const inventory = await host.load(inventoryStubDir);
    assert.equal(inventory.state, 'active', inventory.errors.join('; '));
    const invoicing = await host.load(invoicingDir);
    assert.equal(invoicing.state, 'active', invoicing.errors.join('; '));
    const returns = await host.load(root);
    assert.equal(returns.state, 'active', returns.errors.join('; '));
    await host.setSetting('invoicing', 'credit_note_requires_invoice', false);
    await run(host);
  } finally {
    await host.close();
  }
}

async function seedOrder(host: Host, overrides: Record<string, unknown> = {}) {
  const id = (overrides.id as string) ?? `ord_${Math.random().toString(36).slice(2, 10)}`;
  const lines = (overrides.lines as unknown[]) ?? [
    {
      id: 'line_1',
      variant_id: 'var_1',
      title: 'Widget',
      sku: 'SKU-1',
      quantity: 1,
      unit_price: '5000',
      line_total: '5000',
      currency: 'USD',
      tax_lines: [],
    },
  ];
  await host.callHandler('orders', 'seedOrder', {
    id,
    number: 'ORD-000001',
    series: 'order',
    state: overrides.state ?? 'open',
    payment_state: overrides.payment_state ?? 'captured',
    fulfillment_state: overrides.fulfillment_state ?? 'shipped',
    is_test: false,
    currency: 'USD',
    customer_id: overrides.customer_id ?? 'cus_1',
    email: overrides.email ?? 'buyer@example.com',
    placed_at: overrides.placed_at ?? '2026-03-01T12:00:00.000Z',
    subtotal: overrides.subtotal ?? '5000',
    shipping_total: overrides.shipping_total ?? '0',
    tax_total: overrides.tax_total ?? '0',
    discount_total: overrides.discount_total === undefined ? '0' : overrides.discount_total,
    discount_code: overrides.discount_code ?? null,
    total: overrides.total ?? '5000',
    ship_to: address,
    billing_address: address,
    lines,
  });
  return id;
}

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
  headers: Record<string, string> = {},
) =>
  host.callRoute('returns', {
    method,
    path: pathName,
    params,
    query: {},
    headers,
    body,
  });

function errorReason(answer: { body: unknown }): string | undefined {
  return (answer.body as { error?: { details?: { reason?: string } } }).error?.details?.reason;
}

function errorCode(answer: { body: unknown }): string | undefined {
  return (answer.body as { error?: { code?: string } }).error?.code;
}

test('plugins load active next to orders stub, inventory stub and invoicing', async () => {
  await withHost(async () => {
    // withHost already asserts every load returns state active
    assert.ok(true);
  });
});

test('staff opens, approves, receives with restock, refunds with credit note', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderId },
      { 'idempotency-key': 'ret-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const body = created.body as Record<string, unknown>;
    assert.equal(body.status, 'requested');
    assert.equal(body.requested_by, 'staff');
    const lines = body.lines as Array<Record<string, unknown>>;
    assert.equal(lines[0]?.variant_id, 'var_1');
    assert.equal(lines[0]?.title, 'Widget');
    assert.equal(lines[0]?.sku, 'SKU-1');
    assert.equal(lines[0]?.unit_price, '5000');
    const returnId = body.id as string;

    const calls = (await host.callHandler('orders', 'readCalls', { order_id: orderId })) as {
      calls: Array<{ service: string; input: Record<string, unknown> }>;
    };
    assert.ok(calls.calls.some((call) => call.service === 'set_return_state' && call.input.to === 'requested'));

    const approved = await route(
      host,
      'POST',
      `/returns/${returnId}/approve`,
      {},
      { id: returnId },
      { 'idempotency-key': 'apr-1' },
    );
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal((approved.body as { status: string }).status, 'approved');
    const afterApprove = (await host.callHandler('orders', 'readCalls', { order_id: orderId })) as {
      calls: Array<{ service: string; input: Record<string, unknown> }>;
    };
    assert.ok(afterApprove.calls.some((call) => call.service === 'set_return_state' && call.input.to === 'approved'));

    const received = await route(
      host,
      'POST',
      `/returns/${returnId}/receive`,
      { items: [{ order_line_id: 'line_1', quantity: 1, restock: true }], location_id: 'main' },
      { id: returnId },
      { 'idempotency-key': 'rcv-1' },
    );
    assert.equal(received.status, 200, JSON.stringify(received.body));
    const receivedBody = received.body as Record<string, unknown>;
    assert.equal(receivedBody.status, 'received');
    assert.equal(receivedBody.suggested_amount, '5000');
    const receivedLines = receivedBody.lines as Array<Record<string, unknown>>;
    assert.equal(receivedLines[0]?.restock_status, 'done');
    const inv = (await host.callHandler('inventory', 'readCalls', {})) as {
      calls: Array<Record<string, unknown>>;
    };
    assert.equal(inv.calls.length, 1);
    assert.equal(inv.calls[0]?.ref, `return:${returnId}:line_1`);
    assert.equal(inv.calls[0]?.quantity, 1);
    assert.equal(inv.calls[0]?.reason, 'return');

    const refunded = await route(
      host,
      'POST',
      `/returns/${returnId}/refund`,
      { amount: '400' },
      { id: returnId },
      { 'idempotency-key': 'ref-1' },
    );
    assert.equal(refunded.status, 200, JSON.stringify(refunded.body));
    const refundBody = refunded.body as Record<string, unknown>;
    assert.equal(refundBody.status, 'refunded');
    assert.equal(refundBody.credit_note_status, 'issued');
    assert.equal(refundBody.credit_note_number, 'CN-000001');
    const afterRefund = (await host.callHandler('orders', 'readCalls', { order_id: orderId })) as {
      calls: Array<{ service: string; input: Record<string, unknown> }>;
    };
    const refundCalls = afterRefund.calls.filter((call) => call.service === 'refund_order');
    assert.equal(refundCalls.length, 1);
    assert.equal(refundCalls[0]?.input.refund_key, `return:${returnId}`);
    assert.equal(refundCalls[0]?.input.amount, '400');
  });
});

test('discounted order stores net suggestion; null discount leaves net null', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host, {
      discount_total: '1000',
      discount_code: 'SAVE10',
      subtotal: '10000',
      total: '9000',
      lines: [
        {
          id: 'line_a',
          variant_id: 'var_a',
          title: 'A',
          sku: 'A',
          quantity: 1,
          unit_price: '5000',
          line_total: '5000',
          currency: 'USD',
          tax_lines: [],
        },
        {
          id: 'line_b',
          variant_id: 'var_b',
          title: 'B',
          sku: 'B',
          quantity: 1,
          unit_price: '5000',
          line_total: '5000',
          currency: 'USD',
          tax_lines: [],
        },
      ],
    });
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_a', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderId },
      { 'idempotency-key': 'disc-1' },
    );
    const returnId = (created.body as { id: string }).id;
    await route(host, 'POST', `/returns/${returnId}/approve`, {}, { id: returnId }, { 'idempotency-key': 'disc-apr' });
    const received = await route(
      host,
      'POST',
      `/returns/${returnId}/receive`,
      { items: [{ order_line_id: 'line_a', quantity: 1, restock: false }], location_id: 'main' },
      { id: returnId },
      { 'idempotency-key': 'disc-rcv' },
    );
    const body = received.body as Record<string, unknown>;
    assert.equal(body.suggested_amount, '5000');
    assert.equal(body.suggested_net_amount, '4500');
    assert.equal(body.discount_total, '1000');
    assert.equal(body.discount_code, 'SAVE10');

    const order2 = await seedOrder(host, {
      id: `ord_null_${Math.random().toString(36).slice(2, 8)}`,
      discount_total: null,
      discount_code: null,
    });
    const created2 = await route(
      host,
      'POST',
      `/orders/${order2}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: order2 },
      { 'idempotency-key': 'null-1' },
    );
    const id2 = (created2.body as { id: string }).id;
    await route(host, 'POST', `/returns/${id2}/approve`, {}, { id: id2 }, { 'idempotency-key': 'null-apr' });
    const received2 = await route(
      host,
      'POST',
      `/returns/${id2}/receive`,
      { items: [{ order_line_id: 'line_1', quantity: 1, restock: false }] },
      { id: id2 },
      { 'idempotency-key': 'null-rcv' },
    );
    const body2 = received2.body as Record<string, unknown>;
    assert.equal(body2.suggested_net_amount, null);
    assert.equal(body2.discount_total, null);
    assert.equal(body2.discount_code, null);
  });
});

test('restock not_managed skips; not_found marks failed and receipt still 200', async () => {
  await withHost(async (host) => {
    await host.callHandler('inventory', 'seedFailure', { variant_id: 'var_skip', reason: 'not_managed' });
    const orderSkip = await seedOrder(host, {
      id: `ord_skip_${Math.random().toString(36).slice(2, 8)}`,
      lines: [
        {
          id: 'line_1',
          variant_id: 'var_skip',
          title: 'Skip',
          sku: 'S',
          quantity: 1,
          unit_price: '100',
          line_total: '100',
          currency: 'USD',
          tax_lines: [],
        },
      ],
      total: '100',
      subtotal: '100',
    });
    const created = await route(
      host,
      'POST',
      `/orders/${orderSkip}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderSkip },
      { 'idempotency-key': 'skip-1' },
    );
    const id = (created.body as { id: string }).id;
    await route(host, 'POST', `/returns/${id}/approve`, {}, { id }, { 'idempotency-key': 'skip-apr' });
    const received = await route(
      host,
      'POST',
      `/returns/${id}/receive`,
      { items: [{ order_line_id: 'line_1', quantity: 1, restock: true }], location_id: 'main' },
      { id },
      { 'idempotency-key': 'skip-rcv' },
    );
    assert.equal(received.status, 200);
    assert.equal(
      ((received.body as { lines: Array<{ restock_status: string }> }).lines[0] as { restock_status: string })
        .restock_status,
      'skipped',
    );

    await host.callHandler('inventory', 'clearFailures', {});
    await host.callHandler('inventory', 'seedFailure', { variant_id: 'var_fail', reason: 'not_found' });
    const orderFail = await seedOrder(host, {
      id: `ord_fail_${Math.random().toString(36).slice(2, 8)}`,
      lines: [
        {
          id: 'line_1',
          variant_id: 'var_fail',
          title: 'Fail',
          sku: 'F',
          quantity: 1,
          unit_price: '100',
          line_total: '100',
          currency: 'USD',
          tax_lines: [],
        },
      ],
      total: '100',
      subtotal: '100',
    });
    const created2 = await route(
      host,
      'POST',
      `/orders/${orderFail}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderFail },
      { 'idempotency-key': 'fail-1' },
    );
    const id2 = (created2.body as { id: string }).id;
    await route(host, 'POST', `/returns/${id2}/approve`, {}, { id: id2 }, { 'idempotency-key': 'fail-apr' });
    const received2 = await route(
      host,
      'POST',
      `/returns/${id2}/receive`,
      { items: [{ order_line_id: 'line_1', quantity: 1, restock: true }], location_id: 'missing' },
      { id: id2 },
      { 'idempotency-key': 'fail-rcv' },
    );
    assert.equal(received2.status, 200);
    const body2 = received2.body as { lines: Array<{ restock_status: string }>; restock_failed: string[] };
    assert.equal(body2.lines[0]?.restock_status, 'failed');
    assert.deepEqual(body2.restock_failed, ['line_1']);
  });
});

test('refund replay and open key release allow a new return', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host, {
      lines: [
        {
          id: 'line_1',
          variant_id: 'var_1',
          title: 'Widget',
          sku: 'SKU-1',
          quantity: 2,
          unit_price: '5000',
          line_total: '10000',
          currency: 'USD',
          tax_lines: [],
        },
      ],
      subtotal: '10000',
      total: '10000',
    });
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderId },
      { 'idempotency-key': 'replay-1' },
    );
    const returnId = (created.body as { id: string }).id;
    await route(
      host,
      'POST',
      `/returns/${returnId}/approve`,
      {},
      { id: returnId },
      { 'idempotency-key': 'replay-apr' },
    );
    await route(
      host,
      'POST',
      `/returns/${returnId}/receive`,
      { items: [{ order_line_id: 'line_1', quantity: 1, restock: false }] },
      { id: returnId },
      { 'idempotency-key': 'replay-rcv' },
    );
    const first = await route(
      host,
      'POST',
      `/returns/${returnId}/refund`,
      { amount: '400' },
      { id: returnId },
      { 'idempotency-key': 'replay-ref-1' },
    );
    assert.equal(first.status, 200);
    const second = await route(
      host,
      'POST',
      `/returns/${returnId}/refund`,
      { amount: '400' },
      { id: returnId },
      { 'idempotency-key': 'replay-ref-2' },
    );
    assert.equal(second.status, 200);
    assert.equal((second.body as { replayed: boolean }).replayed, true);
    const after = (await host.callHandler('orders', 'readCalls', { order_id: orderId })) as {
      calls: Array<{ service: string; input: Record<string, unknown> }>;
    };
    const refundCalls = after.calls.filter((call) => call.service === 'refund_order');
    assert.equal(refundCalls.length, 1);

    const again = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'changed_mind' }] },
      { order_id: orderId },
      { 'idempotency-key': 'replay-new' },
    );
    assert.equal(again.status, 201, JSON.stringify(again.body));
  });
});

test('unfulfilled and canceled orders refuse; unknown order is not_found; second open return conflicts', async () => {
  await withHost(async (host) => {
    const unfulfilled = await seedOrder(host, {
      id: `ord_unf_${Math.random().toString(36).slice(2, 8)}`,
      fulfillment_state: 'unfulfilled',
    });
    const badShip = await route(
      host,
      'POST',
      `/orders/${unfulfilled}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: unfulfilled },
      { 'idempotency-key': 'unf-1' },
    );
    assert.equal(errorCode(badShip), 'conflict');
    assert.equal(errorReason(badShip), 'not_shipped');

    const canceled = await seedOrder(host, {
      id: `ord_can_${Math.random().toString(36).slice(2, 8)}`,
      state: 'canceled',
    });
    const badState = await route(
      host,
      'POST',
      `/orders/${canceled}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: canceled },
      { 'idempotency-key': 'can-1' },
    );
    assert.equal(errorCode(badState), 'conflict');
    assert.equal(errorReason(badState), 'order_not_returnable');

    const missing = await route(
      host,
      'POST',
      '/orders/ord_missing/returns',
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: 'ord_missing' },
      { 'idempotency-key': 'miss-1' },
    );
    assert.equal(errorCode(missing), 'not_found');

    const orderId = await seedOrder(host, { id: `ord_open_${Math.random().toString(36).slice(2, 8)}` });
    const first = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderId },
      { 'idempotency-key': 'open-1' },
    );
    assert.equal(first.status, 201);
    const firstId = (first.body as { id: string }).id;
    const second = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderId },
      { 'idempotency-key': 'open-2' },
    );
    assert.equal(errorCode(second), 'conflict');
    assert.equal(errorReason(second), 'return_open');
    assert.equal((second.body as { error?: { details?: { return_id?: string } } }).error?.details?.return_id, firstId);
  });
});

test('failed return state mirror sets mirror_pending and the daily job clears it', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host, { id: `ord_mirror_${Math.random().toString(36).slice(2, 8)}` });
    await host.callHandler('orders', 'seedMirrorFailOnce', { order_id: orderId });
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      { items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { order_id: orderId },
      { 'idempotency-key': 'ret-mirror-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const returnId = (created.body as { id: string }).id;

    // First mirror failed: order return_state stays none.
    const before = (await host.callHandler('orders', 'peekReturnState', { order_id: orderId })) as {
      return_state: string;
    };
    assert.equal(before.return_state, 'none');

    const pending = await host.callHandler('returns', 'peekMirrorPending', { id: returnId });
    assert.equal((pending as { mirror_pending: boolean }).mirror_pending, true);

    const job = (await host.runJob('returns', 'retry-return-mirrors')) as { retried: number; cleared: number };
    assert.equal(job.retried, 1);
    assert.equal(job.cleared, 1);

    const after = (await host.callHandler('orders', 'peekReturnState', { order_id: orderId })) as {
      return_state: string;
    };
    assert.equal(after.return_state, 'requested');
    const cleared = await host.callHandler('returns', 'peekMirrorPending', { id: returnId });
    assert.equal((cleared as { mirror_pending: boolean | null }).mirror_pending, false);
  });
});
