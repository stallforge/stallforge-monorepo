import type { Plain, PluginContext, PluginModule } from '#sdk';
import {
  actorOf,
  asRecord,
  fail,
  idempotencyKeyOf,
  listAll,
  onlyKeys,
  optionalText,
  returnView,
  textOf,
  withinWindow,
} from './common.ts';
import { onErasureRequested } from './erasure.ts';
import type { OrderView } from './links.ts';
import { retryPendingMirrors } from './links.ts';
import { receiveReturn } from './receipt.ts';
import { refundReturn, retryCreditNote } from './refunds.ts';
import {
  adjustCounterOnly,
  approveReturn,
  cancelReturn,
  closeReturn,
  createReturn,
  loadReturn,
  rejectReturn,
  seedCounters,
} from './requests.ts';

function bodyOf(request: Record<string, Plain>): Record<string, Plain> {
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  return body;
}

function parseItems(raw: unknown): Array<{ order_line_id: string; quantity: number; reason_code: string }> {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 20) {
    throw fail('bad_input', 'items must hold 1 to 20 entries');
  }
  return raw.map((entry, at) => {
    const item = asRecord(entry);
    if (item === null) throw fail('bad_input', `items[${at}] must be an object`);
    onlyKeys(item, ['order_line_id', 'quantity', 'reason_code'], `items[${at}]`);
    const order_line_id = textOf(item.order_line_id, 'order_line_id');
    if (typeof item.quantity !== 'number' || !Number.isInteger(item.quantity) || item.quantity < 1) {
      throw fail('bad_input', 'quantity must be a positive integer');
    }
    const reason_code = textOf(item.reason_code, 'reason_code', 50);
    return { order_line_id, quantity: item.quantity, reason_code };
  });
}

function customerActor(request: Record<string, Plain>): { id: string } {
  const actor = request.actor as { type?: unknown; id?: unknown } | undefined;
  if (actor?.type !== 'customer' || typeof actor.id !== 'string') {
    throw fail('unauthenticated', 'sign in to continue');
  }
  return { id: actor.id };
}

function customerView(row: Record<string, Plain>, mode: 'detail' | 'list' = 'detail'): Record<string, Plain> {
  const full = returnView(row);
  if (mode === 'list') {
    const out: Record<string, Plain> = {};
    for (const key of [
      'id',
      'order_id',
      'status',
      'currency',
      'requested_at',
      'refunded_at',
      'refund_amount',
    ] as const) {
      if (key in full) out[key] = full[key] as Plain;
    }
    return out;
  }
  const allow = new Set([
    'id',
    'order_id',
    'status',
    'currency',
    'requested_at',
    'approved_at',
    'received_at',
    'refunded_at',
    'closed_at',
    'refund_amount',
    'lines',
  ]);
  const out: Record<string, Plain> = {};
  for (const key of Object.keys(full)) {
    if (allow.has(key)) out[key] = full[key] as Plain;
  }
  if (Array.isArray(out.lines)) {
    out.lines = (out.lines as Array<Record<string, Plain>>).map((line) => ({
      order_line_id: line.order_line_id,
      title: line.title,
      sku: line.sku,
      quantity: line.quantity,
      received_quantity: line.received_quantity,
      reason_code: line.reason_code,
    })) as unknown as Plain;
  }
  return out;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  onErasureRequested,
  async createReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const orderId = textOf(params.order_id, 'order_id');
    const body = bodyOf(request);
    onlyKeys(body, ['items', 'note'], 'body');
    const items = parseItems(body.items);
    const note = optionalText(body.note, 'note', 500);
    const opKey = idempotencyKeyOf(request);
    const actor = actorOf(request);
    const result = await createReturn(ctx, {
      orderId,
      items,
      note,
      opKey,
      actor,
      requestedBy: 'staff',
      customerId: null,
    });
    return {
      status: result.replayed ? 200 : 201,
      body: { ...returnView(result.ret), replayed: result.replayed },
    };
  },

  async approveReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = asRecord(request.body) ?? {};
    onlyKeys(body, [], 'body');
    idempotencyKeyOf(request);
    const result = await approveReturn(ctx, { id, actor: actorOf(request) });
    return { status: 200, body: { ...returnView(result.ret), replayed: result.replayed } };
  },

  async receiveReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = bodyOf(request);
    onlyKeys(body, ['items', 'location_id'], 'body');
    idempotencyKeyOf(request);
    const locationId =
      body.location_id === undefined || body.location_id === null || body.location_id === ''
        ? null
        : textOf(body.location_id, 'location_id', 100);
    const result = await receiveReturn(ctx, {
      id,
      items: body.items,
      locationId,
      actor: actorOf(request),
    });
    return {
      status: 200,
      body: {
        ...returnView(result.ret),
        restock_failed: result.restock_failed,
        replayed: result.replayed,
      },
    };
  },

  async refundReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = bodyOf(request);
    onlyKeys(body, ['amount'], 'body');
    idempotencyKeyOf(request);
    const result = await refundReturn(ctx, {
      id,
      amount: body.amount,
      actor: actorOf(request),
    });
    return { status: 200, body: { ...returnView(result.ret), replayed: result.replayed } };
  },

  async rejectReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = bodyOf(request);
    onlyKeys(body, ['reason'], 'body');
    idempotencyKeyOf(request);
    const reason = textOf(body.reason, 'reason', 500);
    const result = await rejectReturn(ctx, { id, actor: actorOf(request), reason });
    return { status: 200, body: { ...returnView(result.ret), replayed: result.replayed } };
  },

  async cancelReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = asRecord(request.body) ?? {};
    onlyKeys(body, [], 'body');
    idempotencyKeyOf(request);
    const result = await cancelReturn(ctx, { id, actor: actorOf(request) });
    return { status: 200, body: { ...returnView(result.ret), replayed: result.replayed } };
  },

  async closeReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = asRecord(request.body) ?? {};
    onlyKeys(body, [], 'body');
    idempotencyKeyOf(request);
    const result = await closeReturn(ctx, { id, actor: actorOf(request) });
    return { status: 200, body: { ...returnView(result.ret), replayed: result.replayed } };
  },

  async creditNoteRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const body = asRecord(request.body) ?? {};
    onlyKeys(body, [], 'body');
    idempotencyKeyOf(request);
    const result = await retryCreditNote(ctx, { id, actor: actorOf(request) });
    return { status: 200, body: { ...returnView(result.ret), replayed: result.replayed } };
  },

  async listReturnsRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const query = asRecord(request.query) ?? {};
    const filters = ['order_id', 'status', 'customer_id'].filter((key) => query[key] !== undefined);
    if (filters.length !== 1) {
      throw fail('bad_input', 'exactly one of order_id, status, or customer_id is required');
    }
    const key = filters[0] as string;
    const value = textOf(query[key], key);
    const limitRaw = query.limit;
    const limit =
      typeof limitRaw === 'number' && Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 50 ? limitRaw : 20;
    const cursor = typeof query.cursor === 'string' ? query.cursor : null;
    const page = await ctx.sdk.data.list({
      table: 'returns',
      where: { [key]: value },
      limit,
      cursor,
    });
    return {
      status: 200,
      body: {
        items: page.items.map((row) => returnView(row as Record<string, Plain>)),
        next_cursor: page.next_cursor,
      },
    };
  },

  async getReturnRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    const row = await loadReturn(ctx.sdk, id);
    return { status: 200, body: returnView(row) };
  },

  async customerCreateRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const actor = customerActor(request);
    if ((await ctx.sdk.settings.get('allow_customer_requests')) === false) {
      throw fail('forbidden', 'customer return requests are disabled', {
        reason: 'customer_requests_disabled',
      });
    }
    const body = bodyOf(request);
    onlyKeys(body, ['order_id', 'items', 'note'], 'body');
    const orderId = textOf(body.order_id, 'order_id');
    const items = parseItems(body.items);
    const note = optionalText(body.note, 'note', 500);
    const opKey = idempotencyKeyOf(request);
    const result = await createReturn(ctx, {
      orderId,
      items,
      note,
      opKey,
      actor: actor.id,
      requestedBy: 'customer',
      customerId: actor.id,
      enforceWindow: true,
    });
    return {
      status: result.replayed ? 200 : 201,
      body: { ...customerView(result.ret), replayed: result.replayed },
    };
  },

  async customerListRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const actor = customerActor(request);
    const query = asRecord(request.query) ?? {};
    const limitRaw = query.limit;
    const limit =
      typeof limitRaw === 'number' && Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 50 ? limitRaw : 20;
    const cursor = typeof query.cursor === 'string' ? query.cursor : null;
    const page = await ctx.sdk.data.list({
      table: 'returns',
      where: { customer_id: actor.id },
      limit,
      cursor,
    });
    return {
      status: 200,
      body: {
        items: page.items.map((row) => customerView(row as Record<string, Plain>, 'list')),
        next_cursor: page.next_cursor,
      },
    };
  },

  async customerCancelRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const actor = customerActor(request);
    const params = asRecord(request.params) ?? {};
    const id = textOf(params.id, 'id');
    idempotencyKeyOf(request);
    const row = await loadReturn(ctx.sdk, id);
    if (row.customer_id !== actor.id) throw fail('not_found', `return ${id} does not exist`);
    if (row.status !== 'requested') {
      throw fail('conflict', `return ${row.id} is ${row.status}`, {
        reason: 'invalid_state',
        from: row.status,
      });
    }
    const result = await cancelReturn(ctx, { id, actor: actor.id });
    return { status: 200, body: { ...customerView(result.ret), replayed: result.replayed } };
  },

  async peekMirrorPending(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const id = textOf(input.id, 'id');
    const row = await loadReturn(ctx.sdk, id);
    return { mirror_pending: row.mirror_pending === true ? true : row.mirror_pending === false ? false : null };
  },

  async retryReturnMirrorsJob(_input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return retryPendingMirrors(ctx);
  },

  /** Test helper: race guarded adjusts with the open-return key unused. */
  async raceCounterAdjust(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderedQty = typeof input.ordered_qty === 'number' ? input.ordered_qty : 5;
    const quantity = typeof input.quantity === 'number' ? input.quantity : 1;
    const attempts = typeof input.attempts === 'number' ? input.attempts : 10;
    const order: OrderView = {
      id: 'race-order',
      state: 'open',
      payment_state: 'captured',
      fulfillment_state: 'shipped',
      currency: 'USD',
      customer_id: null,
      placed_at: null,
      email: null,
      discount_total: '0',
      discount_code: null,
      lines: [
        {
          id: 'line_race',
          variant_id: 'var_race',
          title: 'Race',
          sku: 'R',
          quantity: orderedQty,
          unit_price: '1',
        },
      ],
    };
    const counters = await seedCounters(ctx.sdk, order.id, order, [
      { order_line_id: 'line_race', quantity, reason_code: 'damaged' },
    ]);
    const counter = counters.get('line_race');
    if (counter === undefined) throw fail('conflict', 'counter missing');
    const results = await Promise.all(
      Array.from({ length: attempts }, () => adjustCounterOnly(ctx.sdk, counter.id, orderedQty, quantity)),
    );
    return { successes: results.filter(Boolean).length };
  },
};

export { listAll, withinWindow };
