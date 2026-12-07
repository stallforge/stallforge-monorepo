import type { Plain, PluginContext } from '#sdk';
import {
  actorOf,
  asRecord,
  batchIndexOf,
  fail,
  idempotencyKeyOf,
  isCode,
  listAll,
  onlyKeys,
  type Row,
  type Sdk,
  seriesName,
  textOf,
} from './common.ts';
import { documentView, loadOrderView } from './snapshot.ts';

type LooseNumbers = {
  void(input: Record<string, Plain>): Promise<{ voided: true; voided_at: string }>;
};

export async function allocateNumber(sdk: Sdk, input: { series: string; document_type: string; document_id: string }) {
  try {
    return await sdk.numbers.allocate(input);
  } catch (error) {
    if (isCode(error, 'not_found')) {
      throw fail('conflict', `number series ${input.series} is not defined for this store`, {
        reason: 'series_not_defined',
        series: input.series,
      });
    }
    throw error;
  }
}

export async function voidNumber(
  sdk: Sdk,
  input: {
    series: string;
    number: string;
    documentType: string;
    documentId: string;
    reason: string;
  },
) {
  try {
    await (sdk.numbers as unknown as LooseNumbers).void({
      series: input.series,
      number: input.number,
      reason: input.reason.slice(0, 200),
      document_type: input.documentType,
      document_id: input.documentId,
    });
  } catch (error) {
    if (!isCode(error, 'conflict')) throw error;
  }
}

export async function issueInvoice(ctx: PluginContext, input: { orderId: string; actor: string }) {
  const sdk = ctx.sdk;
  const existing = await listAll(sdk, 'documents', { order_id: input.orderId });
  const invoices = existing
    .filter((row) => row.kind === 'invoice')
    .sort((a, b) => Number(b.revision) - Number(a.revision));
  const latest = invoices[0];
  if (latest !== undefined && latest.status === 'issued') {
    return { document: documentView(latest), replayed: true };
  }
  const order = await loadOrderView(ctx, input.orderId);
  if (order.is_test) {
    throw fail('conflict', 'a test order takes no invoice number', { reason: 'test_order' });
  }
  if (order.state !== 'open' && order.state !== 'completed') {
    throw fail('conflict', `order ${order.id} is ${order.state}`, {
      reason: 'order_not_invoicable',
      state: order.state,
    });
  }
  const revision = latest === undefined ? 1 : Number(latest.revision) + 1;
  const docKey = `invoice:${order.id}:${revision}`;
  const series = await seriesName(sdk, 'invoice_series', 'invoice');
  const issued = await allocateNumber(sdk, {
    series,
    document_type: 'invoice',
    document_id: docKey,
  });
  const made = await sdk.data.insert_if_absent({
    table: 'documents',
    key: ['doc_key'],
    row: {
      kind: 'invoice',
      order_id: order.id,
      revision,
      doc_key: docKey,
      series: issued.series,
      number: issued.number,
      status: 'issued',
      currency: order.currency,
      order_number: order.number,
      customer_id: order.customer_id,
      email: order.email,
      subtotal: order.subtotal,
      shipping_total: order.shipping_total,
      tax_total: order.tax_total,
      discount_total: order.discount_total,
      discount_code: order.discount_code,
      buyer_hash: order.buyer_hash,
      total: order.total,
      ship_to: order.ship_to,
      billing_address: order.billing_address,
      lines: order.lines,
      issued_at: issued.issued_at,
      voided_at: null,
      void_reason: null,
      related_invoice_id: null,
      related_invoice_number: null,
      reason: null,
      refund_ref: null,
      anonymized: false,
      actor: input.actor,
    },
  });
  if (made.inserted) {
    await sdk.audit.record({
      action: 'invoice_issued',
      target: String(made.row.id),
      details: { order_id: order.id, number: issued.number },
    });
    await sdk.events.emit('invoice.issued', {
      document_id: String(made.row.id),
      order_id: order.id,
      series: issued.series,
      number: issued.number,
    });
  }
  return { document: documentView(made.row as Row), replayed: !made.inserted };
}

export async function getDocument(sdk: Sdk, id: string): Promise<Row> {
  try {
    return (await sdk.data.get({ table: 'documents', id })) as Row;
  } catch (error) {
    if (isCode(error, 'not_found')) throw fail('not_found', `document ${id} was not found`);
    throw error;
  }
}

export async function listDocuments(
  sdk: Sdk,
  query: Record<string, Plain>,
): Promise<{ items: Array<Record<string, Plain>>; next_cursor: string | null }> {
  const filters = ['order_id', 'number', 'customer_id'].filter((key) => query[key] !== undefined);
  if (filters.length !== 1) {
    throw fail('bad_input', 'list documents with exactly one of order_id, number or customer_id');
  }
  const key = filters[0] as 'order_id' | 'number' | 'customer_id';
  const value = textOf(query[key], key);
  let limit = 50;
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'number' || !Number.isInteger(query.limit) || query.limit < 1 || query.limit > 100) {
      throw fail('bad_input', 'limit must be an integer from 1 to 100');
    }
    limit = query.limit;
  }
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : null;
  const page = await sdk.data.list({
    table: 'documents',
    where: { [key]: value },
    limit,
    cursor,
  });
  return {
    items: (page.items as Row[]).map((row) => documentView(row)),
    next_cursor: page.next_cursor,
  };
}

export async function voidDocument(ctx: PluginContext, input: { id: string; reason: string; actor: string }) {
  const sdk = ctx.sdk;
  let row = await getDocument(sdk, input.id);
  if (row.status === 'void') return { document: documentView(row), replayed: true };

  if (row.kind === 'invoice') {
    const related = (await listAll(sdk, 'documents', { order_id: String(row.order_id) })).filter(
      (item) =>
        item.kind === 'credit_note' && item.status === 'issued' && String(item.related_invoice_id) === String(row.id),
    );
    if (related.length > 0) {
      throw fail('conflict', 'invoice still has live credit notes', { reason: 'has_credit_notes' });
    }
  }

  await voidNumber(sdk, {
    series: String(row.series),
    number: String(row.number),
    documentType: String(row.kind),
    documentId: String(row.doc_key),
    reason: input.reason,
  });

  const voidedAt = new Date().toISOString();
  if (row.kind === 'credit_note') {
    const amount = BigInt(String(row.total));
    let updated = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const totals = await listAll(sdk, 'credit_totals', { order_id: String(row.order_id) });
      const guard = totals[0];
      if (guard === undefined) {
        throw fail('conflict', 'credit totals row is missing for this order', {
          reason: 'credit_totals_missing',
        });
      }
      const next = BigInt(String(guard.credited)) - amount;
      const credited = next < 0n ? '0' : next.toString();
      try {
        await sdk.data.batch({
          operations: [
            {
              op: 'update',
              table: 'documents',
              id: row.id,
              expected_version: row.version,
              patch: {
                status: 'void',
                voided_at: voidedAt,
                void_reason: input.reason.slice(0, 200),
              },
            },
            {
              op: 'update',
              table: 'credit_totals',
              id: String(guard.id),
              expected_version: guard.version,
              patch: { credited },
            },
          ],
        });
        updated = true;
        break;
      } catch (error) {
        const at = batchIndexOf(error);
        if (at === 0 && isCode(error, 'version_conflict')) {
          row = await getDocument(sdk, input.id);
          if (row.status === 'void') return { document: documentView(row), replayed: true };
        }
        if (at !== 1 && at !== 0) throw error;
        if (!isCode(error, 'version_conflict', 'precondition_failed', 'conflict')) throw error;
        if (attempt === 2) throw error;
      }
    }
    if (!updated) {
      throw fail('conflict', 'credit totals changed while voiding; retry', {
        reason: 'credit_totals_busy',
      });
    }
  } else {
    try {
      await sdk.data.update({
        table: 'documents',
        id: row.id,
        expected_version: row.version,
        patch: {
          status: 'void',
          voided_at: voidedAt,
          void_reason: input.reason.slice(0, 200),
        },
      });
    } catch (error) {
      if (isCode(error, 'version_conflict')) {
        row = await getDocument(sdk, input.id);
        if (row.status === 'void') return { document: documentView(row), replayed: true };
      }
      throw error;
    }
  }

  row = await getDocument(sdk, input.id);
  await sdk.audit.record({
    action: 'document_voided',
    target: String(row.id),
    details: { number: row.number, kind: row.kind },
  });
  const eventName = row.kind === 'invoice' ? 'invoice.voided' : 'credit_note.voided';
  await sdk.events.emit(eventName, {
    document_id: String(row.id),
    order_id: String(row.order_id),
    series: String(row.series),
    number: String(row.number),
  });
  return { document: documentView(row), replayed: false };
}

export async function issueInvoiceRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  idempotencyKeyOf(request);
  const params = asRecord(request.params) ?? {};
  const orderId = textOf(params.order_id, 'order_id');
  const body = asRecord(request.body);
  if (body !== null) onlyKeys(body, [], 'body');
  const result = await issueInvoice(ctx, {
    orderId,
    actor: actorOf(request as Record<string, unknown>),
  });
  return {
    status: result.replayed ? 200 : 201,
    body: result,
  };
}

export async function getDocumentRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  const row = await getDocument(ctx.sdk, id);
  return { status: 200, body: { document: documentView(row) } };
}

export async function listDocumentsRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request.query) ?? {};
  const result = await listDocuments(ctx.sdk, query);
  return { status: 200, body: result };
}

export async function voidDocumentRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  idempotencyKeyOf(request);
  const params = asRecord(request.params) ?? {};
  const id = textOf(params.id, 'id');
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['reason'], 'body');
  const reason = textOf(body.reason, 'reason', 200);
  const result = await voidDocument(ctx, {
    id,
    reason,
    actor: actorOf(request as Record<string, unknown>),
  });
  return { status: 200, body: result };
}

export async function issueInvoiceService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['order_id', 'actor'], 'input');
  return issueInvoice(ctx, {
    orderId: textOf(body.order_id, 'order_id'),
    actor: textOf(body.actor, 'actor'),
  });
}

export async function listOrderDocumentsService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const body = asRecord(input);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['order_id'], 'input');
  const orderId = textOf(body.order_id, 'order_id');
  const items = (await listAll(ctx.sdk, 'documents', { order_id: orderId })).map((row) => documentView(row));
  return { items };
}
