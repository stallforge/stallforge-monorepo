import type { PluginContext } from '#sdk';
import { fail, isCode, type Plain, REFUND_AMOUNT, type ReturnLine, type Row } from './common.ts';
import { creditNoteFor, mirrorReturnState, refundThroughOrders } from './links.ts';
import { deleteOpenKey, loadReturn } from './requests.ts';

export async function issueCreditNoteStep(ctx: PluginContext, row: Row, actor: string): Promise<Row> {
  const sdk = ctx.sdk;
  if ((await sdk.settings.get('issue_credit_notes')) === false) {
    return (await sdk.data.update({
      table: 'returns',
      id: row.id,
      expected_version: row.version,
      patch: { credit_note_status: 'skipped' },
    })) as Row;
  }

  const lines = ((Array.isArray(row.lines) ? row.lines : []) as ReturnLine[])
    .filter((line) => (line.received_quantity ?? 0) > 0)
    .map((line) => {
      const qty = line.received_quantity ?? 0;
      const lineTotal = (BigInt(line.unit_price) * BigInt(qty)).toString();
      return {
        title: line.title,
        sku: line.sku || null,
        quantity: qty,
        unit_price: line.unit_price,
        line_total: lineTotal,
      };
    });

  const amount = String(row.refund_amount ?? '');
  try {
    const answer = await creditNoteFor(ctx, {
      orderId: String(row.order_id),
      amount,
      refundRef: `return-${row.id}`,
      lines,
      actor,
    });
    const doc = answer.document;
    return (await sdk.data.update({
      table: 'returns',
      id: row.id,
      expected_version: row.version,
      patch: {
        credit_note_status: 'issued',
        credit_note_id: typeof doc.id === 'string' ? doc.id : null,
        credit_note_number: typeof doc.number === 'string' ? doc.number : null,
        credit_note_error: null,
      },
    })) as Row;
  } catch (error) {
    const code = typeof (error as { code?: string })?.code === 'string' ? (error as { code: string }).code : 'error';
    return (await sdk.data.update({
      table: 'returns',
      id: row.id,
      expected_version: row.version,
      patch: {
        credit_note_status: 'failed',
        credit_note_error: code,
      },
    })) as Row;
  }
}

export async function refundReturn(
  ctx: PluginContext,
  input: { id: string; amount: unknown; actor: string },
): Promise<{ ret: Row; replayed: boolean }> {
  const sdk = ctx.sdk;
  let row = await loadReturn(sdk, input.id);
  if (row.status === 'refunded') return { ret: row, replayed: true };
  if (row.status !== 'received') {
    throw fail('conflict', `return ${row.id} is ${row.status}`, {
      reason: 'invalid_state',
      from: row.status,
    });
  }
  if (typeof input.amount !== 'string' || !REFUND_AMOUNT.test(input.amount)) {
    throw fail('bad_input', 'amount must be a digit string of minor units');
  }
  const amount = input.amount;
  const refundKey = `return:${row.id}`;

  if (row.refund_amount !== null && row.refund_amount !== undefined) {
    if (String(row.refund_amount) !== amount) {
      throw fail('conflict', 'refund amount is locked for this return', {
        reason: 'refund_amount_locked',
        refund_amount: row.refund_amount as Plain,
      });
    }
  } else {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        row = (await sdk.data.update({
          table: 'returns',
          id: row.id,
          expected_version: row.version,
          patch: { refund_amount: amount, refund_key: refundKey },
        })) as Row;
        break;
      } catch (error) {
        if (!isCode(error, 'version_conflict', 'precondition_failed')) throw error;
        row = await loadReturn(sdk, input.id);
        if (row.status === 'refunded') return { ret: row, replayed: true };
        if (row.refund_amount !== null && String(row.refund_amount) !== amount) {
          throw fail('conflict', 'refund amount is locked for this return', {
            reason: 'refund_amount_locked',
            refund_amount: row.refund_amount as Plain,
          });
        }
        if (attempt === 1) throw error;
      }
    }
  }

  const result = await refundThroughOrders(ctx, {
    orderId: String(row.order_id),
    amount: String(row.refund_amount ?? amount),
    refundKey,
    actor: input.actor,
  });

  const open = (await sdk.data.list({ table: 'open_returns', where: { order_id: String(row.order_id) }, limit: 1 }))
    .items[0] as Row | undefined;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const operations: Array<Record<string, unknown>> = [
        {
          op: 'update',
          table: 'returns',
          id: row.id,
          expected_version: row.version,
          patch: {
            status: 'refunded',
            refunded_at: new Date().toISOString(),
            refund_amount: String(result.refunded),
          },
        },
      ];
      if (open !== undefined) {
        operations.push({ op: 'delete', table: 'open_returns', id: open.id });
      }
      const batch = await sdk.data.batch({ operations: operations as never });
      row = batch.results[0] as Row;
      break;
    } catch (error) {
      if (!isCode(error, 'version_conflict', 'precondition_failed')) throw error;
      row = await loadReturn(sdk, input.id);
      if (row.status === 'refunded') return { ret: row, replayed: true };
      if (attempt === 2) throw error;
    }
  }

  row = await issueCreditNoteStep(ctx, row, input.actor);

  await sdk.audit.record({
    action: 'return_refunded',
    target: row.id,
    details: {
      return_id: row.id,
      amount: String(row.refund_amount),
      currency: row.currency,
    },
  });
  await sdk.events.emit('return.refunded', { order_id: row.order_id, return_id: row.id });
  await mirrorReturnState(ctx, {
    orderId: String(row.order_id),
    to: 'refunded',
    returnId: row.id,
    actor: input.actor,
  });

  return { ret: row, replayed: false };
}

export async function retryCreditNote(
  ctx: PluginContext,
  input: { id: string; actor: string },
): Promise<{ ret: Row; replayed: boolean }> {
  const row = await loadReturn(ctx.sdk, input.id);
  if (row.status !== 'refunded') {
    throw fail('conflict', `return ${row.id} is ${row.status}`, {
      reason: 'invalid_state',
      from: row.status,
    });
  }
  if (row.credit_note_status === 'issued' || row.credit_note_status === 'skipped') {
    return { ret: row, replayed: true };
  }
  if (row.credit_note_status !== 'failed') {
    return { ret: row, replayed: true };
  }
  const updated = await issueCreditNoteStep(ctx, row, input.actor);
  return { ret: updated, replayed: false };
}

export { deleteOpenKey };
