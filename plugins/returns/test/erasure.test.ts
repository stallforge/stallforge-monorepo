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
  emitExternal: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  emitted: () => Array<{ name: string; payload: Record<string, unknown>; source: string }>;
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
  line1: '1 Way',
  line2: null,
  city: 'London',
  region: null,
  postal_code: 'SW1A 1AA',
  country: 'GB',
};

async function withHost(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create({ numberSeries })) as Host;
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
    customer_id: overrides.customer_id === undefined ? 'cus_1' : overrides.customer_id,
    email: overrides.email ?? 'buyer@example.com',
    placed_at: '2026-03-01T12:00:00.000Z',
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

test('erasure clears notes for customer and guest hash and always completes', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host, { customer_id: 'cus_erase', email: 'erase@example.com' });
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/returns`,
      {
        items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }],
        note: 'please refund',
      },
      { order_id: orderId },
      { 'idempotency-key': 'er-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const returnId = (created.body as { id: string }).id;
    await route(
      host,
      'POST',
      `/returns/${returnId}/reject`,
      { reason: 'staff private note' },
      { id: returnId },
      { 'idempotency-key': 'er-rj' },
    );

    const guestOrder = await seedOrder(host, {
      id: `ord_guest_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: null,
      email: 'guest@example.com',
    });
    const guest = await route(
      host,
      'POST',
      `/orders/${guestOrder}/returns`,
      {
        items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }],
        note: 'guest note',
      },
      { order_id: guestOrder },
      { 'idempotency-key': 'er-g' },
    );
    assert.equal(guest.status, 201, JSON.stringify(guest.body));
    const guestId = (guest.body as { id: string }).id;

    const otherOrder = await seedOrder(host, {
      id: `ord_other_${Math.random().toString(36).slice(2, 8)}`,
      customer_id: 'cus_other',
      email: 'other@example.com',
    });
    const other = await route(
      host,
      'POST',
      `/orders/${otherOrder}/returns`,
      {
        items: [{ order_line_id: 'line_1', quantity: 1, reason_code: 'damaged' }],
        note: 'keep me',
      },
      { order_id: otherOrder },
      { 'idempotency-key': 'er-o' },
    );
    const otherId = (other.body as { id: string }).id;

    const emailHash = await (async () => {
      // Create a throwaway host crypto through returns callHandler path: use buyer hash via sha256
      const cryptoHost = host as Host & {
        // fallthrough: compute with Node
      };
      void cryptoHost;
      const { createHash } = await import('node:crypto');
      return createHash('sha256').update('guest@example.com').digest('hex');
    })();

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_1',
      customer_id: 'cus_erase',
      email_hash: emailHash,
    });

    const erased = await route(host, 'GET', `/returns/${returnId}`, null, { id: returnId });
    const erasedBody = erased.body as Record<string, unknown>;
    assert.equal(erasedBody.note, null);
    assert.equal(erasedBody.staff_note, null);
    assert.equal(erasedBody.anonymized, true);
    assert.equal(erasedBody.status, 'rejected');
    assert.ok(Array.isArray(erasedBody.lines));

    const guestRow = await route(host, 'GET', `/returns/${guestId}`, null, { id: guestId });
    assert.equal((guestRow.body as { note: unknown }).note, null);
    assert.equal((guestRow.body as { anonymized: boolean }).anonymized, true);

    const otherRow = await route(host, 'GET', `/returns/${otherId}`, null, { id: otherId });
    assert.equal((otherRow.body as { note: string }).note, 'keep me');
    assert.equal((otherRow.body as { anonymized: boolean }).anonymized, false);

    const events = host.emitted().filter((e) => e.name === 'privacy.erasure_completed' && e.source === 'returns');
    assert.ok(
      events.some((e) => {
        const payload = e.payload as { request_id?: string; plugin?: string };
        return payload.request_id === 'req_1' && payload.plugin === 'returns';
      }),
    );

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_1',
      customer_id: 'cus_erase',
      email_hash: emailHash,
    });
    const events2 = host.emitted().filter((e) => e.name === 'privacy.erasure_completed' && e.source === 'returns');
    assert.equal(events2.length, 2);

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_empty',
      customer_id: 'cus_nobody',
    });
    assert.ok(
      host.emitted().some((e) => {
        const payload = e.payload as { request_id?: string };
        return e.name === 'privacy.erasure_completed' && payload.request_id === 'req_empty';
      }),
    );
  });
});
