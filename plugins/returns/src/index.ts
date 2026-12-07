import type { Plain, PluginContext, PluginModule } from '#sdk';
import { actorOf, asRecord, fail, idempotencyKeyOf, onlyKeys, optionalText, returnView, textOf } from './common.ts';
import { receiveReturn } from './receipt.ts';
import { refundReturn } from './refunds.ts';
import { approveReturn, createReturn } from './requests.ts';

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

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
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
};
