import type { Plain, PluginContext } from '#sdk';
import {
  actorOf,
  asRecord,
  batchIndexOf,
  fail,
  idempotencyKeyOf,
  isCode,
  listAll,
  MONEY,
  onlyKeys,
  type Row,
  seriesName,
  textOf,
} from './common.ts';
import { allocateNumber, voidNumber } from './documents.ts';
import { documentView, loadOrderView, type OrderView } from './snapshot.ts';

export type CreditLine = {
  title: string;
  sku: string | null;
  quantity: number;
  unit_price: string;
  line_total: string;
};

export type CreditInput = {
  orderId: string;
  amount: string;
  refundRef: string;
  reason: string;
  lines: CreditLine[];
  actor: string;
};

const MAX_ATTEMPTS = 6;
const AMOUNT_RE = /^[1-9][0-9]{0,18}$/;
const REFUND_REF_RE = /^[A-Za-z0-9._:-]+$/;

function parseCreditLines(value: unknown): CreditLine[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw fail('bad_input', 'lines must be an array');
  if (value.length > 100) throw fail('bad_input', 'lines must have at most 100 entries');
  return value.map((raw, at) => {
    const line = asRecord(raw);
    if (line === null) throw fail('bad_input', `lines[${at}] must be an object`);
    onlyKeys(line, ['title', 'sku', 'quantity', 'unit_price', 'line_total'], `lines[${at}]`);
    const title = textOf(line.title, `lines[${at}].title`, 300);
    const sku = line.sku === undefined || line.sku === null ? null : textOf(line.sku, `lines[${at}].sku`, 100);
    if (
      typeof line.quantity !== 'number' ||
      !Number.isInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > 1_000_000
    ) {
      throw fail('bad_input', `lines[${at}].quantity must be an integer from 1 to 1000000`);
    }
    if (typeof line.unit_price !== 'string' || !MONEY.test(line.unit_price)) {
      throw fail('bad_input', `lines[${at}].unit_price must be a digit string`);
    }
    if (typeof line.line_total !== 'string' || !MONEY.test(line.line_total)) {
      throw fail('bad_input', `lines[${at}].line_total must be a digit string`);
    }
    return {
      title,
      sku,
      quantity: line.quantity,
      unit_price: line.unit_price,
      line_total: line.line_total,
    };
  });
}

export function parseCreditInput(
  body: Record<string, Plain>,
  orderId: string,
  actor: string,
  refundFallback?: string,
): CreditInput {
  onlyKeys(body, ['amount', 'reason', 'refund_ref', 'lines'], 'body');
  if (typeof body.amount !== 'string' || !AMOUNT_RE.test(body.amount)) {
    throw fail('bad_input', 'amount must be a positive digit string');
  }
  const reason = textOf(body.reason, 'reason', 500);
  const refundRaw =
    body.refund_ref === undefined || body.refund_ref === null || body.refund_ref === ''
      ? refundFallback
      : body.refund_ref;
  const refundRef = textOf(refundRaw, 'refund_ref', 120);
  if (!REFUND_REF_RE.test(refundRef)) {
    throw fail('bad_input', 'refund_ref may only use letters, digits, and . _ : -');
  }
  return {
    orderId,
    amount: body.amount,
    refundRef,
    reason,
    lines: parseCreditLines(body.lines),
    actor,
  };
}

function creditNoteRow(
  order: OrderView,
  invoice: Row | undefined,
  input: CreditInput,
  docKey: string,
  issued: { series: string; number: string; issued_at: string },
): Record<string, Plain> {
  return {
    kind: 'credit_note',
    order_id: order.id,
    revision: 0,
    doc_key: docKey,
    series: issued.series,
    number: issued.number,
    status: 'issued',
    currency: order.currency,
    order_number: order.number,
    customer_id: order.customer_id,
    email: order.email,
    subtotal: null,
    shipping_total: null,
    tax_total: null,
    discount_total: null,
    discount_code: null,
    total: input.amount,
    buyer_hash: order.buyer_hash,
    ship_to: order.ship_to,
    billing_address: order.billing_address,
    lines: input.lines,
    issued_at: issued.issued_at,
    voided_at: null,
    void_reason: null,
    related_invoice_id: invoice ? String(invoice.id) : null,
    related_invoice_number: invoice ? String(invoice.number) : null,
    reason: input.reason,
    refund_ref: input.refundRef,
    anonymized: false,
    actor: input.actor,
  };
}

export async function issueCreditNote(ctx: PluginContext, input: CreditInput) {
  const sdk = ctx.sdk;
  const docKey = `credit_note:${input.orderId}:${input.refundRef}`;
  const known = (await listAll(sdk, 'documents', { order_id: input.orderId })).find((row) => row.doc_key === docKey);
  if (known !== undefined) return { document: documentView(known), replayed: true };

  const order = await loadOrderView(ctx, input.orderId, { reconcile: false });
  if (order.is_test) {
    throw fail('conflict', 'a test order takes no credit note number', { reason: 'test_order' });
  }
  const documents = await listAll(sdk, 'documents', { order_id: order.id });
  const invoice = documents
    .filter((row) => row.kind === 'invoice' && row.status === 'issued')
    .sort((a, b) => Number(b.revision) - Number(a.revision))[0];
  const requires = (await sdk.settings.get('credit_note_requires_invoice')) !== false;
  if (requires && invoice === undefined) {
    throw fail('conflict', 'an issued invoice is required before a credit note', {
      reason: 'invoice_required',
    });
  }
  const ceiling = BigInt(invoice === undefined ? order.total : String(invoice.total));
  const amount = BigInt(input.amount);
  const guard = await sdk.data.insert_if_absent({
    table: 'credit_totals',
    key: ['order_id'],
    row: { order_id: order.id, credited: '0' },
  });
  const series = await seriesName(sdk, 'credit_note_series', 'credit_note');
  let issued: { series: string; number: string; issued_at: string } | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const current = (await sdk.data.get({
      table: 'credit_totals',
      id: String(guard.row.id),
    })) as Row;
    const credited = BigInt(String(current.credited));
    if (credited + amount > ceiling) {
      if (issued !== null) {
        await voidNumber(sdk, {
          series: issued.series,
          number: issued.number,
          documentType: 'credit_note',
          documentId: docKey,
          reason: 'credit limit exceeded',
        });
      }
      throw fail('conflict', 'the credit notes of this order would exceed the invoiced total', {
        reason: 'exceeds_invoice',
        credited: credited.toString(),
        ceiling: ceiling.toString(),
      });
    }
    issued ??= await allocateNumber(sdk, {
      series,
      document_type: 'credit_note',
      document_id: docKey,
    });
    try {
      const result = await sdk.data.batch({
        operations: [
          {
            op: 'insert',
            table: 'documents',
            row: creditNoteRow(order, invoice, input, docKey, issued),
          },
          {
            op: 'update',
            table: 'credit_totals',
            id: String(current.id),
            expected_version: current.version,
            patch: { credited: (credited + amount).toString() },
          },
        ],
      });
      const row = result.results[0] as Row;
      await sdk.audit.record({
        action: 'credit_note_issued',
        target: String(row.id),
        details: { order_id: order.id, number: issued.number },
      });
      await sdk.events.emit('credit_note.issued', {
        document_id: String(row.id),
        order_id: order.id,
        series: issued.series,
        number: issued.number,
      });
      return { document: documentView(row), replayed: false };
    } catch (error) {
      const at = batchIndexOf(error);
      if (at === 0) {
        const again = (await listAll(sdk, 'documents', { order_id: order.id })).find((row) => row.doc_key === docKey);
        if (again !== undefined) return { document: documentView(again), replayed: true };
      }
      if (at !== 1 && at !== 0) throw error;
      if (!isCode(error, 'version_conflict', 'precondition_failed', 'conflict')) throw error;
    }
  }
  if (issued !== null) {
    await voidNumber(sdk, {
      series: issued.series,
      number: issued.number,
      documentType: 'credit_note',
      documentId: docKey,
      reason: 'credit totals busy',
    });
  }
  throw fail('conflict', 'credit totals changed while the credit note was issued; retry', {
    reason: 'credit_totals_busy',
  });
}

export async function issueCreditNoteRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const key = idempotencyKeyOf(request);
  const params = asRecord(request.params) ?? {};
  const orderId = textOf(params.order_id, 'order_id');
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  const input = parseCreditInput(body, orderId, actorOf(request as Record<string, unknown>), key);
  const result = await issueCreditNote(ctx, input);
  return { status: result.replayed ? 200 : 201, body: result };
}

export async function issueCreditNoteService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['order_id', 'amount', 'refund_ref', 'reason', 'lines', 'actor'], 'input');
  const orderId = textOf(body.order_id, 'order_id');
  const actor = textOf(body.actor, 'actor');
  const parsed = parseCreditInput(
    {
      amount: body.amount,
      reason: body.reason,
      refund_ref: body.refund_ref,
      ...(body.lines !== undefined ? { lines: body.lines } : {}),
    },
    orderId,
    actor,
  );
  return issueCreditNote(ctx, parsed);
}
