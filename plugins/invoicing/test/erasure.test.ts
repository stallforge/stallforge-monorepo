import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stubDir = path.join(root, 'test/support/orders-stub');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
};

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

async function withHost(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create({ numberSeries: invoiceSeries })) as Host;
  try {
    assert.equal((await host.load(stubDir)).state, 'active');
    assert.equal((await host.load(root)).state, 'active');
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

async function seedAndIssue(
  host: Host,
  overrides: Record<string, unknown>,
  keys: { invoice: string; credit?: string },
) {
  const id = (overrides.id as string) ?? `ord_${Math.random().toString(36).slice(2, 10)}`;
  await host.callHandler('orders', 'seedOrder', {
    id,
    number: 'ORD-1',
    series: 'order',
    state: 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    is_test: false,
    currency: 'USD',
    customer_id: overrides.customer_id ?? 'cus_1',
    email: Object.hasOwn(overrides, 'email') ? overrides.email : 'buyer@example.com',
    placed_at: '2026-03-01T12:00:00.000Z',
    subtotal: '800',
    shipping_total: '100',
    tax_total: '100',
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
        unit_price: '800',
        line_total: '800',
        currency: 'USD',
        tax_lines: [{ name: 'VAT', jurisdiction: 'GB', rate_bps: 1250, tax: '100', rounding: null }],
      },
    ],
  });
  const invoice = await host.callRoute('invoicing', {
    method: 'POST',
    path: `/orders/${id}/invoice`,
    params: { order_id: id },
    query: {},
    headers: { 'idempotency-key': keys.invoice },
    body: {},
  });
  assert.equal(invoice.status, 201, JSON.stringify(invoice.body));
  let creditId: string | undefined;
  if (keys.credit) {
    const credit = await host.callRoute('invoicing', {
      method: 'POST',
      path: `/orders/${id}/credit-notes`,
      params: { order_id: id },
      query: {},
      headers: { 'idempotency-key': keys.credit },
      body: { amount: '100', reason: 'partial', refund_ref: keys.credit },
    });
    assert.equal(credit.status, 201, JSON.stringify(credit.body));
    creditId = (credit.body as { document: { id: string } }).document.id;
  }
  return {
    orderId: id,
    invoiceId: (invoice.body as { document: { id: string } }).document.id,
    creditId,
  };
}

function completions(host: Host) {
  return host.emitted().filter((event) => event.name === 'privacy.erasure_completed');
}

test('erasure redacts personal fields on invoice and credit note for a customer', async () => {
  await withHost(async (host) => {
    const { invoiceId, creditId } = await seedAndIssue(
      host,
      { id: 'ord_erase', customer_id: 'cus_erase', email: 'erase@example.com' },
      { invoice: 'erase-inv', credit: 'erase-cn' },
    );
    assert.ok(creditId);

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_1',
      customer_id: 'cus_erase',
    });

    for (const id of [invoiceId, creditId]) {
      const got = await host.callRoute('invoicing', {
        method: 'GET',
        path: `/documents/${id}`,
        params: { id },
        query: {},
        headers: {},
        body: null,
      });
      const doc = (got.body as { document: Record<string, unknown> }).document;
      assert.equal(doc.email, null);
      assert.equal(doc.billing_address, null);
      assert.equal(doc.buyer_hash, null);
      assert.deepEqual(doc.ship_to, { country: 'GB' });
      assert.equal(doc.anonymized, true);
      assert.equal(doc.number, id === invoiceId ? 'INV-000001' : 'CN-000001');
      assert.equal(doc.series, id === invoiceId ? 'invoice' : 'credit_note');
      assert.equal(doc.total, id === invoiceId ? '1000' : '100');
      assert.equal(doc.status, 'issued');
      assert.ok(typeof doc.issued_at === 'string');
      assert.ok(Array.isArray(doc.lines));
    }

    const done = completions(host).filter(
      (event) =>
        event.payload &&
        (event.payload as { plugin?: string; request_id?: string }).plugin === 'invoicing' &&
        (event.payload as { request_id?: string }).request_id === 'req_1',
    );
    assert.equal(done.length, 1);
  });
});

test('guest invoices redact by email_hash; unmatched events touch nothing', async () => {
  await withHost(async (host) => {
    const email = 'guest@example.com';
    const hash = createHash('sha256').update(email).digest('hex');
    const { invoiceId } = await seedAndIssue(
      host,
      { id: 'ord_guest', customer_id: null, email },
      { invoice: 'guest-inv' },
    );
    const other = await seedAndIssue(
      host,
      { id: 'ord_other', customer_id: 'cus_other', email: 'other@example.com' },
      { invoice: 'other-inv' },
    );

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_guest',
      customer_id: 'cus_unknown',
      email_hash: hash,
    });

    const guest = await host.callRoute('invoicing', {
      method: 'GET',
      path: `/documents/${invoiceId}`,
      params: { id: invoiceId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((guest.body as { document: { anonymized: boolean } }).document.anonymized, true);

    const kept = await host.callRoute('invoicing', {
      method: 'GET',
      path: `/documents/${other.invoiceId}`,
      params: { id: other.invoiceId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((kept.body as { document: { anonymized: boolean; email: string } }).document.anonymized, false);
    assert.equal((kept.body as { document: { email: string } }).document.email, 'other@example.com');

    const before = completions(host).length;
    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_nomatch',
      customer_id: 'cus_nobody',
      email_hash: createHash('sha256').update('nobody@example.com').digest('hex'),
    });
    assert.equal(completions(host).length, before + 1);

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_unknown',
      customer_id: 'cus_nobody2',
    });
    assert.equal(completions(host).length, before + 2);
  });
});

test('erasure is idempotent and still completes with no documents', async () => {
  await withHost(async (host) => {
    const { invoiceId } = await seedAndIssue(
      host,
      { id: 'ord_idem', customer_id: 'cus_idem' },
      { invoice: 'idem-inv' },
    );
    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_idem',
      customer_id: 'cus_idem',
    });
    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_idem',
      customer_id: 'cus_idem',
    });
    const got = await host.callRoute('invoicing', {
      method: 'GET',
      path: `/documents/${invoiceId}`,
      params: { id: invoiceId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((got.body as { document: { anonymized: boolean } }).document.anonymized, true);
    assert.equal(
      completions(host).filter((event) => (event.payload as { request_id?: string }).request_id === 'req_idem').length,
      2,
    );

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_empty',
      customer_id: 'cus_empty',
    });
    assert.equal(
      completions(host).filter((event) => (event.payload as { request_id?: string }).request_id === 'req_empty').length,
      1,
    );
  });
});

test('retain_on_erasure leaves documents unchanged and still emits completion', async () => {
  await withHost(async (host) => {
    const { invoiceId } = await seedAndIssue(
      host,
      { id: 'ord_retain', customer_id: 'cus_retain', email: 'retain@example.com' },
      { invoice: 'retain-inv' },
    );
    await host.setSetting('invoicing', 'retain_on_erasure', true);
    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_retain',
      customer_id: 'cus_retain',
    });
    const got = await host.callRoute('invoicing', {
      method: 'GET',
      path: `/documents/${invoiceId}`,
      params: { id: invoiceId },
      query: {},
      headers: {},
      body: null,
    });
    const doc = (got.body as { document: Record<string, unknown> }).document;
    assert.equal(doc.anonymized, false);
    assert.equal(doc.email, 'retain@example.com');
    assert.equal(
      completions(host).filter((event) => (event.payload as { request_id?: string }).request_id === 'req_retain')
        .length,
      1,
    );
  });
});
