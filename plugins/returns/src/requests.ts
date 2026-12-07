import type { PluginContext } from '#sdk';
import {
  batchIndexOf,
  fail,
  isCode,
  listAll,
  type Plain,
  REASONS,
  type ReturnLine,
  type Row,
  type Sdk,
  withinWindow,
} from './common.ts';
import { buyerHash, loadOrder, mirrorReturnState, type OrderView } from './links.ts';

export type CreateItem = {
  order_line_id: string;
  quantity: number;
  reason_code: string;
};

export type CreateInput = {
  orderId: string;
  items: CreateItem[];
  note: string | null;
  opKey: string;
  actor: string;
  requestedBy: 'staff' | 'customer';
  customerId: string | null;
  enforceWindow?: boolean;
  nowMs?: number;
};

async function findByOpKey(sdk: Sdk, orderId: string, opKey: string): Promise<Row> {
  const rows = await listAll(sdk, 'returns', { order_id: orderId });
  const found = rows.find((row) => row.op_key === opKey);
  if (found === undefined) {
    throw fail('conflict', `return for order ${orderId} could not be recovered`, {
      reason: 'return_replay_missing',
    });
  }
  return found;
}

async function returnOpenError(sdk: Sdk, orderId: string): Promise<Error> {
  const open = (await listAll(sdk, 'open_returns', { order_id: orderId }))[0];
  if (open === undefined) {
    return fail('conflict', `order ${orderId} already has an open return`, {
      reason: 'return_open',
    });
  }
  const existing = await findByOpKey(sdk, orderId, String(open.op_key));
  return fail('conflict', `order ${orderId} already has an open return`, {
    reason: 'return_open',
    return_id: existing.id,
  });
}

function newReturnRow(
  order: OrderView,
  input: CreateInput,
  lines: ReturnLine[],
  hash: string | null,
): Record<string, Plain> {
  return {
    order_id: order.id,
    op_key: input.opKey,
    customer_id: order.customer_id,
    requested_by: input.requestedBy,
    status: 'requested',
    currency: order.currency,
    lines,
    note: input.note,
    staff_note: null,
    suggested_amount: null,
    suggested_net_amount: null,
    discount_total: null,
    discount_code: null,
    buyer_hash: hash,
    refund_amount: null,
    refund_key: null,
    credit_note_status: null,
    credit_note_id: null,
    credit_note_number: null,
    credit_note_error: null,
    requested_at: new Date().toISOString(),
    approved_at: null,
    received_at: null,
    refunded_at: null,
    closed_at: null,
    actor: input.actor,
    anonymized: false,
  };
}

async function finishCreate(ctx: PluginContext, row: Row, actor: string): Promise<void> {
  await ctx.sdk.audit.record({
    action: 'return_requested',
    target: row.id,
    details: { return_id: row.id, order_id: row.order_id },
  });
  await ctx.sdk.events.emit('return.requested', {
    order_id: row.order_id,
    return_id: row.id,
  });
  await mirrorReturnState(ctx, {
    orderId: String(row.order_id),
    to: 'requested',
    returnId: row.id,
    actor,
  });
}

export async function loadReturn(sdk: Sdk, id: string): Promise<Row> {
  const row = await sdk.data.get({ table: 'returns', id });
  if (row === null) throw fail('not_found', `return ${id} does not exist`);
  return row as Row;
}

/** Seeds quantity counters for the requested lines (insert_if_absent per line). */
export async function seedCounters(
  sdk: Sdk,
  orderId: string,
  order: OrderView,
  items: CreateItem[],
): Promise<Map<string, Row>> {
  const byLine = new Map<string, Row>();
  for (const item of items) {
    const line = order.lines.find((entry) => entry.id === item.order_line_id);
    if (line === undefined) continue;
    const result = await sdk.data.insert_if_absent({
      table: 'returned_lines',
      key: ['order_id', 'order_line_id'],
      row: {
        order_id: orderId,
        order_line_id: item.order_line_id,
        ordered_qty: line.quantity,
        returned_qty: 0,
      },
    });
    byLine.set(item.order_line_id, result.row as Row);
  }
  return byLine;
}

export async function createReturn(ctx: PluginContext, input: CreateInput): Promise<{ ret: Row; replayed: boolean }> {
  const sdk = ctx.sdk;
  const order = await loadOrder(ctx, input.orderId);
  if (input.customerId !== null && order.customer_id !== input.customerId) {
    throw fail('not_found', `order ${input.orderId} does not exist`);
  }
  if (order.state !== 'open' && order.state !== 'completed') {
    throw fail('conflict', `order ${order.id} is ${order.state}`, {
      reason: 'order_not_returnable',
      state: order.state,
    });
  }
  if (order.fulfillment_state !== 'shipped' && order.fulfillment_state !== 'delivered') {
    throw fail('conflict', 'only a shipped or delivered order can be returned', {
      reason: 'not_shipped',
      fulfillment_state: order.fulfillment_state,
    });
  }

  if (input.enforceWindow === true) {
    const rawDays = await sdk.settings.get('return_window_days');
    const days = typeof rawDays === 'number' && Number.isFinite(rawDays) && rawDays > 0 ? rawDays : 30;
    if (order.placed_at === null) {
      throw fail('conflict', 'order has no placed_at', { reason: 'not_returnable' });
    }
    if (!withinWindow(order.placed_at, days, input.nowMs ?? Date.now())) {
      throw fail('conflict', 'the return window has closed', { reason: 'outside_return_window' });
    }
  }

  if (input.items.length < 1 || input.items.length > 20) {
    throw fail('bad_input', 'items must hold 1 to 20 lines');
  }
  const seen = new Set<string>();
  const lines = input.items.map((item): ReturnLine => {
    if (seen.has(item.order_line_id)) {
      throw fail('bad_input', `duplicate order line ${item.order_line_id}`);
    }
    seen.add(item.order_line_id);
    if (!Number.isInteger(item.quantity) || item.quantity < 1) {
      throw fail('bad_input', 'quantity must be a positive integer');
    }
    if (!(REASONS as readonly string[]).includes(item.reason_code)) {
      throw fail('bad_input', `reason_code ${item.reason_code} is not allowed`);
    }
    const line = order.lines.find((entry) => entry.id === item.order_line_id);
    if (line === undefined) {
      throw fail('bad_input', `order line ${item.order_line_id} is not on this order`, {
        reason: 'line_not_found',
        order_line_id: item.order_line_id,
      });
    }
    if (item.quantity > line.quantity) {
      throw fail('conflict', `quantity exceeds ordered amount for ${item.order_line_id}`, {
        reason: 'over_returned',
        order_line_id: item.order_line_id,
      });
    }
    return {
      order_line_id: line.id,
      variant_id: line.variant_id,
      title: line.title,
      sku: line.sku,
      unit_price: line.unit_price,
      quantity: item.quantity,
      reason_code: item.reason_code,
      received_quantity: null,
      restock: null,
      restock_location: null,
      restock_status: null,
    };
  });

  const hash = await buyerHash(ctx, order.email);

  try {
    const result = await sdk.data.batch({
      operations: [
        { op: 'insert', table: 'returns', row: newReturnRow(order, input, lines, hash) },
        { op: 'insert', table: 'open_returns', row: { order_id: order.id, op_key: input.opKey } },
      ],
    });
    const row = result.results[0] as Row;
    await finishCreate(ctx, row, input.actor);
    return { ret: row, replayed: false };
  } catch (error) {
    const at = batchIndexOf(error);
    if (at === 0 && isCode(error, 'conflict')) {
      return { ret: await findByOpKey(sdk, order.id, input.opKey), replayed: true };
    }
    if (at === 1 && isCode(error, 'conflict')) throw await returnOpenError(sdk, order.id);
    throw error;
  }
}

export async function approveReturn(
  ctx: PluginContext,
  input: { id: string; actor: string },
): Promise<{ ret: Row; replayed: boolean }> {
  const sdk = ctx.sdk;
  let row = await loadReturn(sdk, input.id);
  if (row.status === 'approved') return { ret: row, replayed: true };
  if (row.status !== 'requested') {
    throw fail('conflict', `return ${row.id} is ${row.status}`, {
      reason: 'invalid_state',
      from: row.status,
    });
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      row = (await sdk.data.update({
        table: 'returns',
        id: row.id,
        expected_version: row.version,
        patch: { status: 'approved', approved_at: new Date().toISOString() },
      })) as Row;
      break;
    } catch (error) {
      if (!isCode(error, 'version_conflict', 'precondition_failed')) throw error;
      row = await loadReturn(sdk, input.id);
      if (row.status === 'approved') return { ret: row, replayed: true };
      if (row.status !== 'requested') {
        throw fail('conflict', `return ${row.id} is ${row.status}`, {
          reason: 'invalid_state',
          from: row.status,
        });
      }
      if (attempt === 1) throw error;
    }
  }
  await sdk.audit.record({
    action: 'return_approved',
    target: row.id,
    details: { return_id: row.id, order_id: row.order_id },
  });
  await sdk.events.emit('return.approved', { order_id: row.order_id, return_id: row.id });
  await mirrorReturnState(ctx, {
    orderId: String(row.order_id),
    to: 'approved',
    returnId: row.id,
    actor: input.actor,
  });
  return { ret: row, replayed: false };
}

export async function findOpenReturn(sdk: Sdk, orderId: string): Promise<Row | null> {
  const open = (await listAll(sdk, 'open_returns', { order_id: orderId }))[0];
  if (open === undefined) return null;
  return findByOpKey(sdk, orderId, String(open.op_key));
}

export async function deleteOpenKey(sdk: Sdk, orderId: string): Promise<void> {
  const open = (await listAll(sdk, 'open_returns', { order_id: orderId }))[0];
  if (open === undefined) return;
  await sdk.data.delete({ table: 'open_returns', id: open.id });
}

export async function releaseCounters(
  sdk: Sdk,
  orderId: string,
  lines: ReturnLine[],
  amounts: Map<string, number>,
): Promise<Array<Record<string, Plain>>> {
  const ops: Array<Record<string, Plain>> = [];
  for (const line of lines) {
    const qty = amounts.get(line.order_line_id) ?? 0;
    if (qty === 0) continue;
    const rows = await listAll(sdk, 'returned_lines', { order_id: orderId });
    const counter = rows.find((row) => row.order_line_id === line.order_line_id);
    if (counter === undefined) continue;
    ops.push({
      op: 'adjust',
      table: 'returned_lines',
      id: counter.id,
      add: { returned_qty: -qty },
    });
  }
  return ops;
}
