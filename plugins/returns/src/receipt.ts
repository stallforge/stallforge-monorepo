import type { PluginContext } from '#sdk';
import { asRecord, fail, isCode, MONEY, type ReturnLine, type Row, textOf } from './common.ts';
import { loadOrder, mirrorReturnState, restockLine } from './links.ts';
import { loadReturn, releaseUnreceived } from './requests.ts';

export type ReceiveItem = {
  order_line_id: string;
  quantity: number;
  restock: boolean;
};

function parseReceiveItems(raw: unknown, lines: ReturnLine[]): ReceiveItem[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) {
    throw fail('bad_input', 'items must hold 1 to 20 entries');
  }
  const byId = new Map(lines.map((line) => [line.order_line_id, line]));
  const seen = new Set<string>();
  const items: ReceiveItem[] = [];
  for (const entry of raw) {
    const body = asRecord(entry);
    if (body === null) throw fail('bad_input', 'each item must be an object');
    const orderLineId = textOf(body.order_line_id, 'order_line_id');
    if (seen.has(orderLineId)) throw fail('bad_input', `duplicate order line ${orderLineId}`);
    seen.add(orderLineId);
    const line = byId.get(orderLineId);
    if (line === undefined) {
      throw fail('bad_input', `order line ${orderLineId} is not on this return`, {
        reason: 'line_not_found',
        order_line_id: orderLineId,
      });
    }
    if (typeof body.quantity !== 'number' || !Number.isInteger(body.quantity)) {
      throw fail('bad_input', 'quantity must be an integer');
    }
    if (body.quantity < 0 || body.quantity > line.quantity) {
      throw fail('bad_input', `quantity must be 0 to ${line.quantity}`);
    }
    if (typeof body.restock !== 'boolean') throw fail('bad_input', 'restock must be a boolean');
    items.push({ order_line_id: orderLineId, quantity: body.quantity, restock: body.restock });
  }
  return items;
}

function computeSuggestions(
  lines: ReturnLine[],
  order: {
    discount_total: string | null;
    discount_code: string | null;
    lines: { unit_price: string; quantity: number }[];
  },
): {
  suggested_amount: string;
  suggested_net_amount: string | null;
  discount_total: string | null;
  discount_code: string | null;
} {
  let suggested = 0n;
  for (const line of lines) {
    const qty = line.received_quantity ?? 0;
    suggested += BigInt(line.unit_price) * BigInt(qty);
  }
  const suggestedAmount = suggested.toString();
  const discountRaw = order.discount_total;
  const hasDiscount = discountRaw !== null && MONEY.test(discountRaw) && BigInt(discountRaw) > 0n;
  if (!hasDiscount) {
    return {
      suggested_amount: suggestedAmount,
      suggested_net_amount: null,
      discount_total: null,
      discount_code: null,
    };
  }
  let itemsSum = 0n;
  for (const line of order.lines) {
    itemsSum += BigInt(line.unit_price) * BigInt(line.quantity);
  }
  const discountTotal = BigInt(discountRaw);
  const share = itemsSum === 0n ? 0n : (discountTotal * suggested) / itemsSum;
  const net = suggested - share;
  return {
    suggested_amount: suggestedAmount,
    suggested_net_amount: (net < 0n ? 0n : net).toString(),
    discount_total: discountRaw,
    discount_code: order.discount_code,
  };
}

async function applyRestocks(
  ctx: PluginContext,
  returnId: string,
  lines: ReturnLine[],
): Promise<{ lines: ReturnLine[]; failed: string[] }> {
  const next = lines.map((line) => ({ ...line }));
  const failed: string[] = [];
  for (const line of next) {
    if (line.restock_status !== 'pending' && line.restock_status !== 'failed') continue;
    const qty = line.received_quantity ?? 0;
    const location = line.restock_location;
    if (qty < 1 || location === null || location === '') {
      line.restock_status = 'skipped';
      continue;
    }
    try {
      const answer = await restockLine(ctx, {
        variantId: line.variant_id,
        locationId: location,
        quantity: qty,
        ref: `return:${returnId}:${line.order_line_id}`,
      });
      if (answer.restocked) {
        line.restock_status = 'done';
      } else if (answer.reason === 'not_managed') {
        line.restock_status = 'skipped';
      } else {
        line.restock_status = 'failed';
        failed.push(line.order_line_id);
      }
    } catch (error) {
      line.restock_status = 'failed';
      failed.push(line.order_line_id);
      void error;
    }
  }
  return { lines: next, failed };
}

async function writeLines(sdk: PluginContext['sdk'], row: Row, lines: ReturnLine[]): Promise<Row> {
  let current = row;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return (await sdk.data.update({
        table: 'returns',
        id: current.id,
        expected_version: current.version,
        patch: { lines },
      })) as Row;
    } catch (error) {
      if (!isCode(error, 'version_conflict', 'precondition_failed')) throw error;
      current = await loadReturn(sdk, row.id);
      if (attempt === 2) throw error;
    }
  }
  return current;
}

export async function receiveReturn(
  ctx: PluginContext,
  input: {
    id: string;
    items: unknown;
    locationId: string | null;
    actor: string;
  },
): Promise<{ ret: Row; restock_failed: string[]; replayed: boolean }> {
  const sdk = ctx.sdk;
  let row = await loadReturn(sdk, input.id);
  let replayed = false;

  if (row.status === 'received') {
    replayed = true;
  } else if (row.status !== 'approved' && row.status !== 'requested') {
    throw fail('conflict', `return ${row.id} is ${row.status}`, {
      reason: 'invalid_state',
      from: row.status,
    });
  }

  const existingLines = (Array.isArray(row.lines) ? row.lines : []) as ReturnLine[];
  let lines = existingLines;
  let suggestions = {
    suggested_amount: row.suggested_amount as string | null,
    suggested_net_amount: row.suggested_net_amount as string | null,
    discount_total: row.discount_total as string | null,
    discount_code: row.discount_code as string | null,
  };

  if (!replayed) {
    const items = parseReceiveItems(input.items, existingLines);
    const byItem = new Map(items.map((item) => [item.order_line_id, item]));
    let locationId = input.locationId;
    if (locationId === null || locationId === '') {
      const setting = await sdk.settings.get('restock_location');
      if (typeof setting === 'string' && setting.trim() !== '') locationId = setting.trim();
      else locationId = null;
    }
    const needsRestock = items.some((item) => item.restock && item.quantity > 0);
    if (needsRestock && (locationId === null || locationId === '')) {
      throw fail('bad_input', 'location_id is required when restocking', {
        reason: 'location_required',
      });
    }

    lines = existingLines.map((line) => {
      const item = byItem.get(line.order_line_id);
      const received = item?.quantity ?? 0;
      const restock = item?.restock ?? false;
      return {
        ...line,
        received_quantity: received,
        restock,
        restock_location: restock && received > 0 ? locationId : null,
        restock_status: restock && received > 0 ? 'pending' : 'skipped',
      };
    });

    const order = await loadOrder(ctx, String(row.order_id));
    suggestions = computeSuggestions(lines, order);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        row = (await sdk.data.update({
          table: 'returns',
          id: row.id,
          expected_version: row.version,
          patch: {
            status: 'received',
            received_at: new Date().toISOString(),
            lines,
            suggested_amount: suggestions.suggested_amount,
            suggested_net_amount: suggestions.suggested_net_amount,
            discount_total: suggestions.discount_total,
            discount_code: suggestions.discount_code,
          },
        })) as Row;
        break;
      } catch (error) {
        if (!isCode(error, 'version_conflict', 'precondition_failed')) throw error;
        row = await loadReturn(sdk, input.id);
        if (row.status === 'received') {
          replayed = true;
          lines = (Array.isArray(row.lines) ? row.lines : []) as ReturnLine[];
          break;
        }
        if (attempt === 1) throw error;
      }
    }
  } else {
    lines = existingLines;
  }

  const restocked = await applyRestocks(ctx, row.id, lines);
  row = await writeLines(sdk, row, restocked.lines);

  if (!replayed) {
    await releaseUnreceived(sdk, String(row.order_id), restocked.lines);
    await sdk.audit.record({
      action: 'return_received',
      target: row.id,
      details: {
        return_id: row.id,
        order_id: row.order_id,
        line_count: restocked.lines.length,
      },
    });
    await sdk.events.emit('return.received', { order_id: row.order_id, return_id: row.id });
    await mirrorReturnState(ctx, {
      orderId: String(row.order_id),
      to: 'received',
      returnId: row.id,
      actor: input.actor,
    });
  }

  return { ret: row, restock_failed: restocked.failed, replayed };
}
