import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import publicFields from '../public-fields.json' with { type: 'json' };
import { withinWindow } from '../src/common.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ordersStubDir = path.join(root, 'test/support/orders-stub');
const inventoryStubDir = path.join(root, 'test/support/inventory-stub');
const invoicingDir = path.resolve(root, '../invoicing');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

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
  line1: '1 Way',
  line2: null,
  city: 'London',
  region: null,
  postal_code: 'SW1A 1AA',
  country: 'GB',
};

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create({ numberSeries });
  try {
    for (const dir of [ordersStubDir, inventoryStubDir, invoicingDir, root]) {
      const loaded = await host.load(dir);
      assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    }
    await host.setSetting('invoicing', 'credit_note_requires_invoice', false);
    await run(host);
  } finally {
    await host.close();
  }
}

async function seedOrder(host: Host, overrides: Record<string, unknown> = {}) {
  const id = (overrides.id as string) ?? `ord_${Math.random().toString(36).slice(2, 10)}`;
  await host.callHandler('orders', 'seedOrder', {
    id,
    number: 'ORD-1',
    series: 'order',
    state: 'open',
    payment_state: 'captured',
    fulfillment_state: 'shipped',
    is_test: false,
    currency: 'USD',
    customer_id: overrides.customer_id ?? 'cus_1',
    email: 'buyer@example.com',
    placed_at:
      overrides.placed_at !== undefined ? overrides.placed_at : new Date(Date.now() - 2 * 86_400_000).toISOString(),
    subtotal: '1000',
    shipping_total: '0',
    tax_total: '0',
    discount_total: '0',
    discount_code: null,
    total: '1000',
    ship_to: address,
    billing_address: address,
    lines: [
      {
        id: 'line_1',
        variant_id: 'var_1',
        title: 'Widget',
        sku: 'SKU-1',
        quantity: 1,
        unit_price: '1000',
        line_total: '1000',
        currency: 'USD',
        tax_lines: [],
      },
    ],
  });
  return id;
}

const call = (
  host: Host,
  method: string,
  routePath: string,
  body: unknown = null,
  options: {
    actor?: { type: 'customer'; id: string; session_id?: string };
    headers?: Record<string, string>;
    params?: Record<string, string>;
    query?: Record<string, unknown>;
  } = {},
) =>
  host.callRoute('returns', {
    method,
    path: routePath,
    params: options.params ?? {},
    query: options.query ?? {},
    headers: options.headers ?? {},
    body,
    ...(options.actor ? { actor: options.actor } : {}),
  });

function keysOf(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object') return prefix ? [prefix] : [];
  if (Array.isArray(value)) {
    if (value.length === 0) return prefix ? [prefix] : [];
    return keysOf(value[0], `${prefix}[]`);
  }
  const out: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = prefix ? `${prefix}.${key}` : key;
    if (child !== null && typeof child === 'object') out.push(...keysOf(child, next));
    else out.push(next);
  }
  return out;
}

function assertPublicOnly(body: unknown) {
  const allow = new Set(publicFields.allow);
  for (const key of keysOf(body)) {
    if (key === 'replayed' || key === 'next_cursor' || key === 'items' || key.startsWith('items[].')) {
      const normalized = key.replace(/^items\[\]\./, 'items[].');
      if (key === 'items' || key === 'next_cursor' || key === 'replayed') continue;
      assert.ok(allow.has(normalized) || allow.has(key), `unexpected field ${key}`);
      continue;
    }
    if (key.startsWith('lines[].')) {
      assert.ok(allow.has(key), `unexpected field ${key}`);
      continue;
    }
    assert.ok(allow.has(key), `unexpected field ${key}`);
  }
}

test('withinWindow is inclusive at day 30 and false one ms later', () => {
  const placed = '2026-01-01T00:00:00.000Z';
  const start = Date.parse(placed);
  assert.equal(withinWindow(placed, 30, start + 30 * 86_400_000), true);
  assert.equal(withinWindow(placed, 30, start + 30 * 86_400_000 + 1), false);
  assert.equal(withinWindow(null, 30, start), false);
  assert.equal(withinWindow('not-a-date', 30, start), false);
});

test('customer routes require actor and own the order', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host, { customer_id: 'c1' });
    const noActor = await call(
      host,
      'POST',
      '/store/returns',
      {
        order_id: orderId,
        items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }],
      },
      { headers: { 'idempotency-key': 'na-1' } },
    );
    assert.ok(
      [401, 500].includes(noActor.status) ||
        (noActor.body as { error?: { code?: string } }).error?.code === 'unauthenticated',
    );

    const actor = { type: 'customer' as const, id: 'c1', session_id: 's1' };
    const created = await call(
      host,
      'POST',
      '/store/returns',
      { order_id: orderId, items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { actor, headers: { 'idempotency-key': 'c-1' } },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assertPublicOnly(created.body);

    const otherOrder = await seedOrder(host, {
      id: `ord_c2_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'c2',
    });
    const denied = await call(
      host,
      'POST',
      '/store/returns',
      { order_id: otherOrder, items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { actor, headers: { 'idempotency-key': 'c-2' } },
    );
    assert.equal((denied.body as { error?: { code?: string } }).error?.code, 'not_found');

    const withBodyCustomer = await call(
      host,
      'POST',
      '/store/returns',
      {
        order_id: orderId,
        customer_id: 'c1',
        items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }],
      },
      { actor, headers: { 'idempotency-key': 'c-3' } },
    );
    assert.equal((withBodyCustomer.body as { error?: { code?: string } }).error?.code, 'bad_input');
  });
});

test('return window and allow_customer_requests setting', async () => {
  await withHost(async (host) => {
    const actor = { type: 'customer' as const, id: 'c1', session_id: 's1' };
    const old = await seedOrder(host, {
      id: `ord_old_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'c1',
      placed_at: new Date(Date.now() - 31 * 86_400_000).toISOString(),
    });
    const outside = await call(
      host,
      'POST',
      '/store/returns',
      { order_id: old, items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { actor, headers: { 'idempotency-key': 'w-1' } },
    );
    assert.equal(
      (outside.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'outside_return_window',
    );

    // Just inside the inclusive 30-day window (exact boundary is covered by withinWindow unit test).
    const edge = await seedOrder(host, {
      id: `ord_edge_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'c1',
      placed_at: new Date(Date.now() - 30 * 86_400_000 + 60_000).toISOString(),
    });
    const ok = await call(
      host,
      'POST',
      '/store/returns',
      { order_id: edge, items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { actor, headers: { 'idempotency-key': 'w-2' } },
    );
    assert.equal(ok.status, 201, JSON.stringify(ok.body));

    const noPlace = await seedOrder(host, {
      id: `ord_np_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'c1',
      placed_at: null,
    });
    const missingPlace = await call(
      host,
      'POST',
      '/store/returns',
      { order_id: noPlace, items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { actor, headers: { 'idempotency-key': 'w-3' } },
    );
    assert.equal(
      (missingPlace.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'not_returnable',
    );

    await host.setSetting('returns', 'allow_customer_requests', false);
    const disabledOrder = await seedOrder(host, {
      id: `ord_dis_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'c1',
    });
    const disabled = await call(
      host,
      'POST',
      '/store/returns',
      {
        order_id: disabledOrder,
        items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }],
      },
      { actor, headers: { 'idempotency-key': 'w-4' } },
    );
    assert.equal(
      (disabled.body as { error?: { details?: { reason?: string } } }).error?.details?.reason,
      'customer_requests_disabled',
    );
    const listed = await call(host, 'GET', '/store/returns', null, { actor });
    assert.equal(listed.status, 200);
    assertPublicOnly(listed.body);
  });
});

test('customer list and cancel are owner-scoped', async () => {
  await withHost(async (host) => {
    const actor = { type: 'customer' as const, id: 'c1', session_id: 's1' };
    const other = { type: 'customer' as const, id: 'c2', session_id: 's2' };
    const orderId = await seedOrder(host, {
      id: `ord_own_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'c1',
    });
    const created = await call(
      host,
      'POST',
      '/store/returns',
      { order_id: orderId, items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }] },
      { actor, headers: { 'idempotency-key': 'own-1' } },
    );
    const returnId = (created.body as { id: string }).id;
    const list = await call(host, 'GET', '/store/returns', null, { actor });
    assert.equal((list.body as { items: unknown[] }).items.length, 1);
    const otherList = await call(host, 'GET', '/store/returns', null, { actor: other });
    assert.equal((otherList.body as { items: unknown[] }).items.length, 0);
    const stolen = await call(
      host,
      'POST',
      `/store/returns/${returnId}/cancel`,
      {},
      {
        actor: other,
        params: { id: returnId },
        headers: { 'idempotency-key': 'own-2' },
      },
    );
    assert.equal((stolen.body as { error?: { code?: string } }).error?.code, 'not_found');
    const canceled = await call(
      host,
      'POST',
      `/store/returns/${returnId}/cancel`,
      {},
      {
        actor,
        params: { id: returnId },
        headers: { 'idempotency-key': 'own-3' },
      },
    );
    assert.equal(canceled.status, 200);
    assertPublicOnly(canceled.body);
  });
});
