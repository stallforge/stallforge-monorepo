import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stubDir = path.join(root, 'test/support/orders-stub');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const invoiceSeries = [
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

async function withHost(
  run: (host: Host) => Promise<void>,
  options: { numberSeries?: typeof invoiceSeries | [] } = {},
) {
  const host = await createTestkitAdapter().create({
    numberSeries: options.numberSeries === undefined ? invoiceSeries : options.numberSeries,
  });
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

function defaultOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: overrides.id ?? `ord_${Math.random().toString(36).slice(2, 10)}`,
    number: overrides.number ?? 'ORD-000001',
    series: overrides.series ?? 'order',
    state: overrides.state ?? 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    is_test: overrides.is_test ?? false,
    currency: 'USD',
    customer_id: overrides.customer_id ?? 'cus_1',
    email: Object.hasOwn(overrides, 'email') ? overrides.email : '  Buyer@Example.COM ',
    placed_at: '2026-03-01T12:00:00.000Z',
    subtotal: overrides.subtotal ?? '10000',
    shipping_total: overrides.shipping_total ?? '500',
    tax_total: overrides.tax_total ?? '900',
    discount_total: overrides.discount_total === undefined ? '1000' : overrides.discount_total,
    discount_code: overrides.discount_code === undefined ? 'SAVE10' : overrides.discount_code,
    total: overrides.total ?? '10400',
    ship_to: overrides.ship_to === undefined ? address : overrides.ship_to,
    billing_address: overrides.billing_address === undefined ? address : overrides.billing_address,
    lines: overrides.lines ?? [
      {
        id: 'line_1',
        variant_id: 'var_1',
        title: 'Widget',
        sku: 'SKU-1',
        quantity: 1,
        unit_price: '10000',
        line_total: '10000',
        currency: 'USD',
        tax_lines: [
          {
            name: 'VAT',
            jurisdiction: 'GB',
            rate_bps: 900,
            tax: '900',
            rounding: 'half_up',
          },
        ],
      },
    ],
  };
}

async function seedOrder(host: Host, overrides: Record<string, unknown> = {}) {
  const order = defaultOrder(overrides);
  const result = (await host.callHandler('orders', 'seedOrder', order)) as { id: string };
  return { id: result.id, order };
}

const route = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
  headers: Record<string, string> = {},
  query: Record<string, string | number> = {},
) =>
  host.callRoute('invoicing', {
    method,
    path: pathName,
    params,
    query,
    headers,
    body,
  });

function errorReason(answer: { body: unknown }): string | undefined {
  return (answer.body as { error?: { details?: { reason?: string } } }).error?.details?.reason;
}

function errorCode(answer: { body: unknown }): string | undefined {
  return (answer.body as { error?: { code?: string } }).error?.code;
}

test('plugin loads active next to the stub orders plugin with invoice series', async () => {
  await withHost(async () => {});
});

test('POST invoice for an open order returns 201 with frozen totals and INV-000001', async () => {
  await withHost(async (host) => {
    const { id, order } = await seedOrder(host);
    const created = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'inv-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const body = created.body as {
      document: Record<string, unknown>;
      replayed: boolean;
    };
    assert.equal(body.replayed, false);
    const doc = body.document;
    assert.equal(doc.kind, 'invoice');
    assert.equal(doc.number, 'INV-000001');
    assert.equal(doc.status, 'issued');
    assert.equal(doc.revision, 1);
    assert.equal(doc.order_id, id);
    assert.equal(doc.currency, 'USD');
    assert.equal(doc.subtotal, order.subtotal);
    assert.equal(doc.shipping_total, order.shipping_total);
    assert.equal(doc.tax_total, order.tax_total);
    assert.equal(doc.discount_total, '1000');
    assert.equal(doc.discount_code, 'SAVE10');
    assert.equal(doc.total, '10400');
    assert.ok(typeof doc.issued_at === 'string' && doc.issued_at.length > 10);
    assert.deepEqual(doc.ship_to, address);
    assert.deepEqual(doc.billing_address, address);
    const lines = doc.lines as Array<{ tax_lines: unknown[] }>;
    assert.equal(lines.length, 1);
    assert.equal(lines[0]?.tax_lines.length, 1);
  });
});

test('stored money fields equal the stub character for character', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, {
      subtotal: '10000',
      shipping_total: '500',
      tax_total: '900',
      discount_total: '1000',
      discount_code: 'SAVE10',
      total: '10400',
    });
    const created = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'money-1' },
    );
    const doc = (created.body as { document: Record<string, string> }).document;
    assert.equal(doc.subtotal, '10000');
    assert.equal(doc.shipping_total, '500');
    assert.equal(doc.tax_total, '900');
    assert.equal(doc.discount_total, '1000');
    assert.equal(doc.discount_code, 'SAVE10');
    assert.equal(doc.total, '10400');
  });
});

test('totals that do not reconcile answer conflict and create nothing', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, {
      subtotal: '10000',
      shipping_total: '500',
      tax_total: '900',
      discount_total: '1000',
      total: '9999',
    });
    const answer = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'bad-totals' },
    );
    assert.equal(answer.status, 409);
    assert.equal(errorReason(answer), 'order_totals_do_not_reconcile');
    const details = (answer.body as { error: { details: Record<string, string> } }).error.details;
    assert.equal(details.subtotal, '10000');
    assert.equal(details.shipping_total, '500');
    assert.equal(details.tax_total, '900');
    assert.equal(details.discount_total, '1000');
    assert.equal(details.total, '9999');
    const listed = await route(host, 'GET', '/documents', null, {}, {}, { order_id: id });
    assert.equal(listed.status, 200);
    assert.equal((listed.body as { items: unknown[] }).items.length, 0);
  });
});

test('null discount fields skip the equality check and store nulls', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host, {
      discount_total: null,
      discount_code: null,
      subtotal: '10000',
      shipping_total: '500',
      tax_total: '900',
      total: '11400',
    });
    const created = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'legacy-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const doc = (created.body as { document: Record<string, unknown> }).document;
    assert.equal(doc.discount_total, null);
    assert.equal(doc.discount_code, null);
  });
});

test('buyer_hash is the sha256 of trimmed lowercased email, or null', async () => {
  await withHost(async (host) => {
    const expected = createHash('sha256').update('buyer@example.com').digest('hex');
    const { id } = await seedOrder(host, { email: '  Buyer@Example.COM ' });
    const created = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'hash-1' },
    );
    const doc = (created.body as { document: { buyer_hash: string | null; email: string } }).document;
    assert.equal(doc.email, '  Buyer@Example.COM ');
    assert.equal(doc.buyer_hash, expected);

    const guest = await seedOrder(host, { id: 'ord_no_email', email: null, customer_id: null });
    const second = await route(
      host,
      'POST',
      `/orders/${guest.id}/invoice`,
      {},
      { order_id: guest.id },
      { 'idempotency-key': 'hash-2' },
    );
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.equal((second.body as { document: { email: unknown } }).document.email, null);
  });
});

test('second POST with a new idempotency key returns 200 replayed and does not advance the series', async () => {
  await withHost(async (host) => {
    const first = await seedOrder(host, { id: 'ord_a' });
    const one = await route(
      host,
      'POST',
      `/orders/${first.id}/invoice`,
      {},
      { order_id: first.id },
      { 'idempotency-key': 'replay-a' },
    );
    assert.equal(one.status, 201);
    const docId = (one.body as { document: { id: string; number: string } }).document.id;
    const number = (one.body as { document: { number: string } }).document.number;
    const two = await route(
      host,
      'POST',
      `/orders/${first.id}/invoice`,
      {},
      { order_id: first.id },
      { 'idempotency-key': 'replay-b' },
    );
    assert.equal(two.status, 200);
    const body = two.body as { document: { id: string; number: string }; replayed: boolean };
    assert.equal(body.replayed, true);
    assert.equal(body.document.id, docId);
    assert.equal(body.document.number, number);

    const other = await seedOrder(host, { id: 'ord_b' });
    const next = await route(
      host,
      'POST',
      `/orders/${other.id}/invoice`,
      {},
      { order_id: other.id },
      { 'idempotency-key': 'replay-c' },
    );
    assert.equal(next.status, 201);
    assert.equal((next.body as { document: { number: string } }).document.number, 'INV-000002');
  });
});

test('ten concurrent POSTs for one order end with one document and one number', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host);
    const answers = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        route(host, 'POST', `/orders/${id}/invoice`, {}, { order_id: id }, { 'idempotency-key': `race-${index}` }),
      ),
    );
    for (const answer of answers) {
      assert.ok(answer.status === 201 || answer.status === 200, JSON.stringify(answer.body));
    }
    const listed = await route(host, 'GET', '/documents', null, {}, {}, { order_id: id });
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<{ number: string }> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.number, 'INV-000001');
  });
});

test('draft pending canceled and test orders are refused; unknown is not_found', async () => {
  await withHost(async (host) => {
    for (const state of ['draft', 'pending', 'canceled']) {
      const { id } = await seedOrder(host, { state, id: `ord_${state}` });
      const answer = await route(
        host,
        'POST',
        `/orders/${id}/invoice`,
        {},
        { order_id: id },
        { 'idempotency-key': `state-${state}` },
      );
      assert.equal(answer.status, 409, state);
      assert.equal(errorReason(answer), 'order_not_invoicable');
    }
    const testOrder = await seedOrder(host, { id: 'ord_test', is_test: true });
    const testAnswer = await route(
      host,
      'POST',
      `/orders/${testOrder.id}/invoice`,
      {},
      { order_id: testOrder.id },
      { 'idempotency-key': 'test-order' },
    );
    assert.equal(testAnswer.status, 409);
    assert.equal(errorReason(testAnswer), 'test_order');

    const missing = await route(
      host,
      'POST',
      '/orders/missing/invoice',
      {},
      { order_id: 'missing' },
      { 'idempotency-key': 'missing' },
    );
    assert.equal(missing.status, 404);
    assert.equal(errorCode(missing), 'not_found');
  });
});

test('missing invoice series answers series_not_defined and creates no row', async () => {
  await withHost(
    async (host) => {
      const { id } = await seedOrder(host);
      const answer = await route(
        host,
        'POST',
        `/orders/${id}/invoice`,
        {},
        { order_id: id },
        { 'idempotency-key': 'no-series' },
      );
      assert.equal(answer.status, 409);
      assert.equal(errorReason(answer), 'series_not_defined');
      const listed = await route(host, 'GET', '/documents', null, {}, {}, { order_id: id });
      assert.equal((listed.body as { items: unknown[] }).items.length, 0);
    },
    { numberSeries: [] },
  );
});

test('partial orders answer is orders_contract_incomplete', async () => {
  await withHost(async (host) => {
    const missingTax = await seedOrder(host, {
      id: 'ord_no_tax',
      lines: [
        {
          id: 'line_1',
          variant_id: 'var_1',
          title: 'Widget',
          sku: 'SKU-1',
          quantity: 1,
          unit_price: '10000',
          line_total: '10000',
          currency: 'USD',
        },
      ],
    });
    const taxAnswer = await route(
      host,
      'POST',
      `/orders/${missingTax.id}/invoice`,
      {},
      { order_id: missingTax.id },
      { 'idempotency-key': 'incomplete-tax' },
    );
    assert.equal(taxAnswer.status, 409);
    assert.equal(errorReason(taxAnswer), 'orders_contract_incomplete');

    const omitPayload = defaultOrder({ id: 'ord_omit_bill2' }) as Record<string, unknown>;
    delete omitPayload.billing_address;
    await host.callHandler('orders', 'seedOrder', omitPayload);
    const billAnswer = await route(
      host,
      'POST',
      '/orders/ord_omit_bill2/invoice',
      {},
      { order_id: 'ord_omit_bill2' },
      { 'idempotency-key': 'incomplete-bill' },
    );
    assert.equal(billAnswer.status, 409);
    assert.equal(errorReason(billAnswer), 'orders_contract_incomplete');
  });
});

test('after a voided invoice the next issue is revision 2 with a new number', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host);
    const first = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'rev-1' },
    );
    const doc = (first.body as { document: { id: string; number: string; revision: number } }).document;
    assert.equal(doc.revision, 1);
    const voided = await route(
      host,
      'POST',
      `/documents/${doc.id}/void`,
      { reason: 'wrong totals' },
      { id: doc.id },
      { 'idempotency-key': 'rev-void' },
    );
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const second = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'rev-2' },
    );
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const next = (second.body as { document: { id: string; number: string; revision: number } }).document;
    assert.equal(next.revision, 2);
    assert.equal(next.number, 'INV-000002');
    assert.notEqual(next.id, doc.id);
    const old = await route(host, 'GET', `/documents/${doc.id}`, null, { id: doc.id });
    assert.equal((old.body as { document: { status: string; number: string } }).document.status, 'void');
    assert.equal((old.body as { document: { number: string } }).document.number, doc.number);
  });
});

test('manifest has no mutating PUT PATCH DELETE routes', async () => {
  const fs = await import('node:fs');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8')) as {
    routes: Array<{ method: string; path: string }>;
  };
  for (const routeDef of manifest.routes) {
    assert.notEqual(routeDef.method, 'PUT');
    assert.notEqual(routeDef.method, 'PATCH');
    assert.notEqual(routeDef.method, 'DELETE');
  }
});

test('GET document by id and by number; bare list and body keys are bad_input', async () => {
  await withHost(async (host) => {
    const { id } = await seedOrder(host);
    const created = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      {},
      { order_id: id },
      { 'idempotency-key': 'get-1' },
    );
    const doc = (created.body as { document: { id: string; number: string } }).document;
    const byId = await route(host, 'GET', `/documents/${doc.id}`, null, { id: doc.id });
    assert.equal(byId.status, 200);
    assert.equal((byId.body as { document: { id: string } }).document.id, doc.id);

    const byNumber = await route(host, 'GET', '/documents', null, {}, {}, { number: 'INV-000001' });
    assert.equal(byNumber.status, 200);
    assert.equal((byNumber.body as { items: Array<{ id: string }> }).items[0]?.id, doc.id);

    const bare = await route(host, 'GET', '/documents');
    assert.equal(bare.status, 400);
    assert.equal(errorCode(bare), 'bad_input');

    const withBody = await route(
      host,
      'POST',
      `/orders/${id}/invoice`,
      { unexpected: true },
      { order_id: id },
      { 'idempotency-key': 'body-key' },
    );
    assert.equal(withBody.status, 400);
    assert.equal(errorCode(withBody), 'bad_input');
  });
});
