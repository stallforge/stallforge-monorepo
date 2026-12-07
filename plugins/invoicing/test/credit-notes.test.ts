import assert from 'node:assert/strict';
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

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create({ numberSeries: invoiceSeries });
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

async function seedOrder(host: Host, overrides: Record<string, unknown> = {}) {
  const id = (overrides.id as string) ?? `ord_${Math.random().toString(36).slice(2, 10)}`;
  await host.callHandler('orders', 'seedOrder', {
    id,
    number: 'ORD-000001',
    series: 'order',
    state: overrides.state ?? 'open',
    payment_state: 'authorized',
    fulfillment_state: 'unfulfilled',
    is_test: overrides.is_test ?? false,
    currency: 'USD',
    customer_id: overrides.customer_id ?? 'cus_1',
    email: 'buyer@example.com',
    placed_at: '2026-03-01T12:00:00.000Z',
    subtotal: '800',
    shipping_total: '100',
    tax_total: '100',
    discount_total: '0',
    discount_code: null,
    total: overrides.total ?? '1000',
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
  return id;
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

async function issueInvoice(host: Host, orderId: string, key: string) {
  const answer = await route(
    host,
    'POST',
    `/orders/${orderId}/invoice`,
    {},
    { order_id: orderId },
    { 'idempotency-key': key },
  );
  assert.equal(answer.status, 201, JSON.stringify(answer.body));
  return (answer.body as { document: { id: string; number: string; total: string } }).document;
}

test('POST credit note against an invoice returns 201 with CN-000001 and related invoice fields', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    const invoice = await issueInvoice(host, orderId, 'inv-cn-1');
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '500', reason: 'damaged item', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'cn-1' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const doc = (created.body as { document: Record<string, unknown> }).document;
    assert.equal(doc.kind, 'credit_note');
    assert.equal(doc.number, 'CN-000001');
    assert.equal(doc.total, '500');
    assert.equal(doc.related_invoice_id, invoice.id);
    assert.equal(doc.related_invoice_number, invoice.number);
    assert.equal(doc.subtotal, null);
    assert.equal(doc.shipping_total, null);
    assert.equal(doc.tax_total, null);

    const over = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '600', reason: 'too much', refund_ref: 'probe' },
      { order_id: orderId },
      { 'idempotency-key': 'cn-probe' },
    );
    assert.equal(over.status, 409);
    assert.equal(errorReason(over), 'exceeds_invoice');
    const details = (over.body as { error: { details: { credited: string; ceiling: string } } }).error.details;
    assert.equal(details.credited, '500');
    assert.equal(details.ceiling, '1000');
  });
});

test('same refund_ref replays and does not advance the credit-note series', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    await issueInvoice(host, orderId, 'inv-replay');
    const first = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '500', reason: 'damaged item', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'cn-r1-a' },
    );
    assert.equal(first.status, 201);
    const docId = (first.body as { document: { id: string; number: string } }).document.id;
    const second = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '500', reason: 'damaged item', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'cn-r1-b' },
    );
    assert.equal(second.status, 200);
    assert.equal((second.body as { replayed: boolean }).replayed, true);
    assert.equal((second.body as { document: { id: string } }).document.id, docId);

    const next = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '100', reason: 'partial', refund_ref: 'r2' },
      { order_id: orderId },
      { 'idempotency-key': 'cn-r2' },
    );
    assert.equal(next.status, 201);
    assert.equal((next.body as { document: { number: string } }).document.number, 'CN-000002');
  });
});

test('credit note over the ceiling voids the allocated number', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    await issueInvoice(host, orderId, 'inv-ceiling');
    await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '500', reason: 'first', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'ceil-1' },
    );
    const over = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '600', reason: 'too much', refund_ref: 'r2' },
      { order_id: orderId },
      { 'idempotency-key': 'ceil-2' },
    );
    assert.equal(over.status, 409);
    assert.equal(errorReason(over), 'exceeds_invoice');
    const listed = await route(host, 'GET', '/documents', null, {}, {}, { order_id: orderId });
    const notes = (listed.body as { items: Array<{ kind: string; status: string }> }).items.filter(
      (item) => item.kind === 'credit_note',
    );
    assert.equal(notes.length, 1);
    assert.equal(notes[0]?.status, 'issued');

    const later = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '100', reason: 'ok', refund_ref: 'r3' },
      { order_id: orderId },
      { 'idempotency-key': 'ceil-3' },
    );
    assert.equal(later.status, 201);
    // Over-limit refused before allocate when the counter already exceeds; next live number is CN-000002.
    assert.equal((later.body as { document: { number: string } }).document.number, 'CN-000002');
  });
});

test('invalid credit-note inputs are bad_input', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    await issueInvoice(host, orderId, 'inv-bad');
    const cases: Array<{ body: Record<string, unknown>; key: string }> = [
      { body: { amount: '0', reason: 'x', refund_ref: 'r' }, key: 'bad-0' },
      { body: { amount: '-5', reason: 'x', refund_ref: 'r' }, key: 'bad-neg' },
      { body: { amount: '10.5', reason: 'x', refund_ref: 'r' }, key: 'bad-dec' },
      { body: { amount: 10, reason: 'x', refund_ref: 'r' }, key: 'bad-num' },
      { body: { amount: '10', reason: '', refund_ref: 'r' }, key: 'bad-reason' },
      { body: { amount: '10', reason: 'x', refund_ref: 'a'.repeat(121) }, key: 'bad-ref-len' },
      { body: { amount: '10', reason: 'x', refund_ref: 'has space' }, key: 'bad-ref-space' },
      {
        body: {
          amount: '10',
          reason: 'x',
          refund_ref: 'r',
          lines: Array.from({ length: 101 }, (_, i) => ({
            title: `t${i}`,
            sku: null,
            quantity: 1,
            unit_price: '1',
            line_total: '1',
          })),
        },
        key: 'bad-lines',
      },
      {
        body: {
          amount: '10',
          reason: 'x',
          refund_ref: 'r',
          lines: [{ title: 't', sku: null, quantity: 1, unit_price: '1.5', line_total: '1' }],
        },
        key: 'bad-unit',
      },
    ];
    for (const entry of cases) {
      const answer = await route(
        host,
        'POST',
        `/orders/${orderId}/credit-notes`,
        entry.body,
        { order_id: orderId },
        { 'idempotency-key': entry.key },
      );
      assert.equal(answer.status, 400, entry.key);
      assert.equal(errorCode(answer), 'bad_input', entry.key);
    }
  });
});

test('invoice_required by default; setting false uses the order total as ceiling', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host, { total: '1000' });
    const blocked = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '100', reason: 'no invoice', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'req-1' },
    );
    assert.equal(blocked.status, 409);
    assert.equal(errorReason(blocked), 'invoice_required');

    await host.setSetting('invoicing', 'credit_note_requires_invoice', false);
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '100', reason: 'allowed', refund_ref: 'r2' },
      { order_id: orderId },
      { 'idempotency-key': 'req-2' },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const doc = (created.body as { document: Record<string, unknown> }).document;
    assert.equal(doc.related_invoice_id, null);
    assert.equal(doc.related_invoice_number, null);
  });
});

test('five concurrent credit notes of 300 against 1000 end with three issued and two conflicts', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    await issueInvoice(host, orderId, 'inv-race');
    const answers = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        route(
          host,
          'POST',
          `/orders/${orderId}/credit-notes`,
          { amount: '300', reason: 'race', refund_ref: `race-${index}` },
          { order_id: orderId },
          { 'idempotency-key': `race-cn-${index}` },
        ),
      ),
    );
    const ok = answers.filter((answer) => answer.status === 201);
    const conflicts = answers.filter((answer) => answer.status === 409);
    assert.equal(ok.length, 3, JSON.stringify(answers.map((a) => a.body)));
    assert.equal(conflicts.length, 2);
    for (const conflict of conflicts) {
      assert.equal(errorReason(conflict), 'exceeds_invoice');
    }
    const listed = await route(host, 'GET', '/documents', null, {}, {}, { order_id: orderId });
    const notes = (listed.body as { items: Array<{ kind: string; status: string; total: string }> }).items.filter(
      (item) => item.kind === 'credit_note' && item.status === 'issued',
    );
    assert.equal(notes.length, 3);
    const credited = notes.reduce((sum, note) => sum + BigInt(note.total), 0n);
    assert.equal(credited, 900n);

    const next = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '100', reason: 'after race', refund_ref: 'after' },
      { order_id: orderId },
      { 'idempotency-key': 'after-race' },
    );
    assert.equal(next.status, 201);
    const number = (next.body as { document: { number: string } }).document.number;
    // Race losers may allocate then void, so the next live number can skip ahead.
    assert.match(number, /^CN-00000[4-6]$/);
  });
});

test('void credit note subtracts from credit_totals and never reuses the number', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    await issueInvoice(host, orderId, 'inv-void-cn');
    const created = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '400', reason: 'to void', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'void-cn-1' },
    );
    const doc = (created.body as { document: { id: string; number: string } }).document;
    const voided = await route(
      host,
      'POST',
      `/documents/${doc.id}/void`,
      { reason: 'mistake' },
      { id: doc.id },
      { 'idempotency-key': 'void-1' },
    );
    assert.equal(voided.status, 200, JSON.stringify(voided.body));
    const body = voided.body as { document: { status: string; voided_at: string }; replayed: boolean };
    assert.equal(body.document.status, 'void');
    assert.ok(typeof body.document.voided_at === 'string');
    assert.equal(body.replayed, false);

    const emitted = host.emitted().filter((event) => event.name === 'credit_note.voided');
    assert.equal(emitted.length, 1);

    const again = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '400', reason: 'again', refund_ref: 'r2' },
      { order_id: orderId },
      { 'idempotency-key': 'void-cn-2' },
    );
    assert.equal(again.status, 201);
    assert.equal((again.body as { document: { number: string } }).document.number, 'CN-000002');
  });
});

test('void invoice blocked by live credit notes; succeeds after; replay returns 200', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    const invoice = await issueInvoice(host, orderId, 'inv-void-inv');
    const note = await route(
      host,
      'POST',
      `/orders/${orderId}/credit-notes`,
      { amount: '100', reason: 'partial', refund_ref: 'r1' },
      { order_id: orderId },
      { 'idempotency-key': 'block-1' },
    );
    const noteId = (note.body as { document: { id: string } }).document.id;
    const blocked = await route(
      host,
      'POST',
      `/documents/${invoice.id}/void`,
      { reason: 'wrong' },
      { id: invoice.id },
      { 'idempotency-key': 'void-blocked' },
    );
    assert.equal(blocked.status, 409);
    assert.equal(errorReason(blocked), 'has_credit_notes');

    await route(
      host,
      'POST',
      `/documents/${noteId}/void`,
      { reason: 'clear' },
      { id: noteId },
      { 'idempotency-key': 'void-note' },
    );
    const voided = await route(
      host,
      'POST',
      `/documents/${invoice.id}/void`,
      { reason: 'correct' },
      { id: invoice.id },
      { 'idempotency-key': 'void-inv' },
    );
    assert.equal(voided.status, 200);
    assert.equal((voided.body as { document: { status: string } }).document.status, 'void');

    const replay = await route(
      host,
      'POST',
      `/documents/${invoice.id}/void`,
      { reason: 'again' },
      { id: invoice.id },
      { 'idempotency-key': 'void-inv-2' },
    );
    assert.equal(replay.status, 200);
    assert.equal((replay.body as { replayed: boolean }).replayed, true);
  });
});

test('issue_credit_note service returns document and rejects unknown keys', async () => {
  await withHost(async (host) => {
    const orderId = await seedOrder(host);
    await issueInvoice(host, orderId, 'inv-svc');
    const result = (await host.callHandler('invoicing', 'issueCreditNoteService', {
      order_id: orderId,
      amount: '150',
      refund_ref: 'svc-1',
      reason: 'service path',
      lines: [],
      actor: 'staff',
    })) as { document: { kind: string; number: string }; replayed: boolean };
    assert.equal(result.document.kind, 'credit_note');
    assert.equal(result.document.number, 'CN-000001');
    assert.equal(result.replayed, false);

    await assert.rejects(
      () =>
        host.callHandler('invoicing', 'issueCreditNoteService', {
          order_id: orderId,
          amount: '10',
          refund_ref: 'svc-2',
          reason: 'x',
          actor: 'staff',
          extra: true,
        }),
      (error: unknown) => (error as { code?: string }).code === 'bad_input',
    );
  });
});
