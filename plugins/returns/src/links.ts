import type { PluginContext } from '#sdk';
import { fail, isCode, MONEY, type Plain } from './common.ts';

export type OrderView = {
  id: string;
  state: string;
  payment_state: string;
  fulfillment_state: string;
  currency: string;
  customer_id: string | null;
  placed_at: string | null;
  email: string | null;
  discount_total: string | null;
  discount_code: string | null;
  lines: {
    id: string;
    variant_id: string;
    title: string;
    sku: string;
    quantity: number;
    unit_price: string;
  }[];
};

const incomplete = (what: string) =>
  fail('conflict', `the orders service answer lacks ${what}`, {
    reason: 'orders_contract_incomplete',
    missing: what,
  });

export async function loadOrder(ctx: PluginContext, orderId: string): Promise<OrderView> {
  const answer = (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'get_order_document_view',
    input: { order_id: orderId },
  })) as { order?: Record<string, Plain> };
  const order = answer?.order;
  if (order === undefined || order === null) throw incomplete('order');
  for (const key of ['state', 'payment_state', 'fulfillment_state', 'currency'] as const) {
    if (typeof order[key] !== 'string') throw incomplete(key);
  }
  if (!Array.isArray(order.lines)) throw incomplete('lines');
  if (!('discount_total' in order)) throw incomplete('discount_total');
  if (
    order.discount_total !== null &&
    (typeof order.discount_total !== 'string' || !MONEY.test(order.discount_total))
  ) {
    throw incomplete('discount_total');
  }
  const lines = order.lines.map((raw, at) => {
    const line = raw as Record<string, Plain>;
    if (typeof line.id !== 'string' || typeof line.variant_id !== 'string') {
      throw incomplete(`lines[${at}].id`);
    }
    if (typeof line.unit_price !== 'string' || !MONEY.test(line.unit_price)) {
      throw incomplete(`lines[${at}].unit_price`);
    }
    return {
      id: line.id,
      variant_id: line.variant_id,
      title: String(line.title ?? '').slice(0, 300),
      sku: String(line.sku ?? '').slice(0, 100),
      quantity: Number(line.quantity),
      unit_price: line.unit_price,
    };
  });
  return {
    id: String(order.id),
    state: order.state as string,
    payment_state: order.payment_state as string,
    fulfillment_state: order.fulfillment_state as string,
    currency: order.currency as string,
    customer_id: typeof order.customer_id === 'string' ? order.customer_id : null,
    placed_at: typeof order.placed_at === 'string' ? order.placed_at : null,
    email: typeof order.email === 'string' ? order.email : null,
    discount_total: order.discount_total as string | null,
    discount_code: typeof order.discount_code === 'string' ? order.discount_code.slice(0, 100) : null,
    lines,
  };
}

/** SHA-256 hex of the trimmed, lowercased email, the value an erasure request carries as email_hash. */
export async function buyerHash(ctx: PluginContext, email: string | null): Promise<string | null> {
  if (email === null || email.trim() === '') return null;
  return ctx.sdk.crypto.sha256({ data_text: email.trim().toLowerCase() });
}

/** Best effort after the return row committed: the return table is the truth, the order dimension is a mirror. */
async function setMirrorPending(ctx: PluginContext, returnId: string, pending: boolean): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const row = (await ctx.sdk.data.get({ table: 'returns', id: returnId })) as {
        id: string;
        version: number;
        mirror_pending?: unknown;
      };
      if (pending === true && row.mirror_pending === true) return;
      if (pending === false && row.mirror_pending !== true) return;
      await ctx.sdk.data.update({
        table: 'returns',
        id: returnId,
        expected_version: row.version,
        patch: { mirror_pending: pending },
      });
      return;
    } catch (error) {
      if (!isCode(error, 'version_conflict') || attempt === 2) throw error;
    }
  }
}

export async function mirrorReturnState(
  ctx: PluginContext,
  input: { orderId: string; to: string; returnId: string; actor: string },
): Promise<boolean> {
  try {
    await ctx.sdk.plugins.call({
      plugin: 'orders',
      service: 'set_return_state',
      input: {
        order_id: input.orderId,
        to: input.to,
        actor: input.actor,
        return_id: input.returnId,
      },
    });
    await setMirrorPending(ctx, input.returnId, false);
    return true;
  } catch (error) {
    await ctx.sdk.audit.record({
      action: 'return_mirror_failed',
      target: input.returnId,
      details: { to: input.to, code: isCode(error, 'conflict') ? 'conflict' : 'error' },
    });
    await setMirrorPending(ctx, input.returnId, true);
    return false;
  }
}

export async function retryPendingMirrors(ctx: PluginContext): Promise<{ retried: number; cleared: number }> {
  let retried = 0;
  let cleared = 0;
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table: 'returns',
      where: { mirror_pending: true },
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    for (const item of page.items) {
      const row = item as unknown as { id: string; order_id: unknown; status: unknown };
      retried += 1;
      const ok = await mirrorReturnState(ctx, {
        orderId: String(row.order_id),
        to: String(row.status),
        returnId: row.id,
        actor: 'system:retry-return-mirrors',
      });
      if (ok) cleared += 1;
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return { retried, cleared };
}

export async function refundThroughOrders(
  ctx: PluginContext,
  input: { orderId: string; amount: string; refundKey: string; actor: string },
): Promise<{ refunded: string; replayed?: boolean; parts: Plain[] }> {
  return (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'refund_order',
    input: {
      order_id: input.orderId,
      amount: input.amount,
      refund_key: input.refundKey,
      actor: input.actor,
    },
  })) as { refunded: string; replayed?: boolean; parts: Plain[] };
}

export async function restockLine(
  ctx: PluginContext,
  input: { variantId: string; locationId: string; quantity: number; ref: string },
): Promise<{ restocked: boolean; replayed: boolean; reason?: string }> {
  return (await ctx.sdk.plugins.call({
    plugin: 'inventory',
    service: 'restock',
    input: {
      variant_id: input.variantId,
      location_id: input.locationId,
      quantity: input.quantity,
      ref: input.ref,
      reason: 'return',
    },
  })) as { restocked: boolean; replayed: boolean; reason?: string };
}

export async function creditNoteFor(
  ctx: PluginContext,
  input: {
    orderId: string;
    amount: string;
    refundRef: string;
    lines: Array<{
      title: string;
      sku: string | null;
      quantity: number;
      unit_price: string;
      line_total: string;
    }>;
    actor: string;
  },
): Promise<{ document: Record<string, Plain>; replayed: boolean }> {
  return (await ctx.sdk.plugins.call({
    plugin: 'invoicing',
    service: 'issue_credit_note',
    input: {
      order_id: input.orderId,
      amount: input.amount,
      refund_ref: input.refundRef,
      reason: 'customer return',
      lines: input.lines,
      actor: input.actor,
    },
  })) as { document: Record<string, Plain>; replayed: boolean };
}
