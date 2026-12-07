import type { Plain, PluginContext } from '#sdk';
import {
  actorOf,
  asRecord,
  fail,
  isCode,
  listAll,
  loadFulfillment,
  nowIso,
  onlyKeys,
  optionalText,
  type Row,
  textOf,
} from './common.ts';
import { fulfillmentView } from './fulfillments.ts';

type LineQty = { order_line_id: string; quantity: number };

function parseTrackingBody(body: Record<string, Plain> | null): {
  carrier: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
} {
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, ['carrier', 'tracking_number', 'tracking_url'], 'body');
  const trackingUrl = optionalText(body.tracking_url, 'tracking_url', 2000);
  if (trackingUrl !== null && !trackingUrl.startsWith('https://')) {
    throw fail('bad_input', 'tracking_url must start with https://');
  }
  return {
    carrier: optionalText(body.carrier, 'carrier'),
    tracking_number: optionalText(body.tracking_number, 'tracking_number'),
    tracking_url: trackingUrl,
  };
}

function linesOf(row: Row): LineQty[] {
  const raw = row.lines;
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => {
    const item = asRecord(entry) ?? {};
    return {
      order_line_id: String(item.order_line_id ?? ''),
      quantity: Number(item.quantity ?? 0),
    };
  });
}

async function syncAfterShip(ctx: PluginContext, orderId: string, actor: string) {
  const fulfillments = await listAll(ctx.sdk, 'fulfillments', { order_id: orderId });
  const counters = await listAll(ctx.sdk, 'fulfilled_lines', { order_id: orderId });
  const shippedQty = new Map<string, number>();
  for (const row of fulfillments) {
    if (row.status !== 'shipped' && row.status !== 'delivered') continue;
    for (const line of linesOf(row)) {
      shippedQty.set(line.order_line_id, (shippedQty.get(line.order_line_id) ?? 0) + line.quantity);
    }
  }
  const allCovered =
    counters.length > 0 &&
    counters.every((row) => (shippedQty.get(String(row.order_line_id)) ?? 0) >= Number(row.ordered_qty));
  const to = allCovered ? 'shipped' : 'partially_fulfilled';
  return (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'set_fulfillment_state',
    input: { order_id: orderId, to, actor },
  })) as { order: { fulfillment_state: string }; capture: Plain };
}

async function syncAfterDeliver(ctx: PluginContext, orderId: string, actor: string) {
  const fulfillments = await listAll(ctx.sdk, 'fulfillments', { order_id: orderId });
  const counters = await listAll(ctx.sdk, 'fulfilled_lines', { order_id: orderId });
  const shippedQty = new Map<string, number>();
  for (const row of fulfillments) {
    if (row.status !== 'shipped' && row.status !== 'delivered') continue;
    for (const line of linesOf(row)) {
      shippedQty.set(line.order_line_id, (shippedQty.get(line.order_line_id) ?? 0) + line.quantity);
    }
  }
  const allCovered =
    counters.length > 0 &&
    counters.every((row) => (shippedQty.get(String(row.order_line_id)) ?? 0) >= Number(row.ordered_qty));
  const active = fulfillments.filter((row) => row.status !== 'canceled');
  if (!allCovered || !active.every((row) => row.status === 'delivered')) return null;
  return (await ctx.sdk.plugins.call({
    plugin: 'orders',
    service: 'set_fulfillment_state',
    input: { order_id: orderId, to: 'delivered', actor },
  })) as { order: { fulfillment_state: string }; capture: Plain };
}

function shippedPayload(orderId: string, fulfillmentId: string, row: Row): Record<string, Plain> {
  const payload: Record<string, Plain> = { order_id: orderId, fulfillment_id: fulfillmentId };
  if (typeof row.tracking_number === 'string') payload.tracking_number = row.tracking_number;
  if (typeof row.carrier === 'string') payload.carrier = row.carrier;
  if (typeof row.tracking_url === 'string') payload.tracking_url = row.tracking_url;
  return payload;
}

export async function markShipped(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const orderId = textOf(params.order_id, 'order_id');
  const fulfillmentId = textOf(params.fulfillment_id, 'fulfillment_id');
  const actor = actorOf(request as Record<string, unknown>);
  const tracking = parseTrackingBody(asRecord(request.body) ?? {});
  let row = await loadFulfillment(ctx.sdk, orderId, fulfillmentId);

  if (row.status === 'shipped') {
    const sync = await syncAfterShip(ctx, orderId, actor);
    return {
      status: 200,
      body: {
        fulfillment: fulfillmentView(row),
        replayed: true,
        order_state: { fulfillment_state: sync.order.fulfillment_state, capture: sync.capture },
      },
    };
  }
  if (row.status !== 'pending') {
    throw fail('conflict', `fulfillment is ${String(row.status)}`, {
      reason: 'invalid_state',
      status: row.status,
    });
  }

  try {
    row = (await ctx.sdk.data.update({
      table: 'fulfillments',
      id: row.id,
      expected_version: row.version,
      patch: {
        status: 'shipped',
        shipped_at: nowIso(),
        carrier: tracking.carrier,
        tracking_number: tracking.tracking_number,
        tracking_url: tracking.tracking_url,
      },
    })) as Row;
  } catch (error) {
    if (isCode(error, 'version_conflict')) {
      row = await loadFulfillment(ctx.sdk, orderId, fulfillmentId);
      if (row.status === 'shipped') {
        const sync = await syncAfterShip(ctx, orderId, actor);
        return {
          status: 200,
          body: {
            fulfillment: fulfillmentView(row),
            replayed: true,
            order_state: { fulfillment_state: sync.order.fulfillment_state, capture: sync.capture },
          },
        };
      }
    }
    throw error;
  }

  const sync = await syncAfterShip(ctx, orderId, actor);
  await ctx.sdk.events.emit('order.shipped', shippedPayload(orderId, fulfillmentId, row));
  return {
    status: 200,
    body: {
      fulfillment: fulfillmentView(row),
      order_state: { fulfillment_state: sync.order.fulfillment_state, capture: sync.capture },
    },
  };
}

export async function markDelivered(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const orderId = textOf(params.order_id, 'order_id');
  const fulfillmentId = textOf(params.fulfillment_id, 'fulfillment_id');
  const actor = actorOf(request as Record<string, unknown>);
  let row = await loadFulfillment(ctx.sdk, orderId, fulfillmentId);

  if (row.status === 'delivered') {
    const sync = await syncAfterDeliver(ctx, orderId, actor);
    return {
      status: 200,
      body: {
        fulfillment: fulfillmentView(row),
        replayed: true,
        ...(sync ? { order_state: { fulfillment_state: sync.order.fulfillment_state, capture: sync.capture } } : {}),
      },
    };
  }
  if (row.status !== 'shipped') {
    throw fail('conflict', `fulfillment is ${String(row.status)}`, {
      reason: 'invalid_state',
      status: row.status,
    });
  }

  try {
    row = (await ctx.sdk.data.update({
      table: 'fulfillments',
      id: row.id,
      expected_version: row.version,
      patch: { status: 'delivered', delivered_at: nowIso() },
    })) as Row;
  } catch (error) {
    if (isCode(error, 'version_conflict')) {
      row = await loadFulfillment(ctx.sdk, orderId, fulfillmentId);
      if (row.status === 'delivered') {
        const sync = await syncAfterDeliver(ctx, orderId, actor);
        return {
          status: 200,
          body: {
            fulfillment: fulfillmentView(row),
            replayed: true,
            ...(sync
              ? { order_state: { fulfillment_state: sync.order.fulfillment_state, capture: sync.capture } }
              : {}),
          },
        };
      }
    }
    throw error;
  }

  const sync = await syncAfterDeliver(ctx, orderId, actor);
  await ctx.sdk.events.emit('order.delivered', { order_id: orderId, fulfillment_id: fulfillmentId });
  return {
    status: 200,
    body: {
      fulfillment: fulfillmentView(row),
      ...(sync ? { order_state: { fulfillment_state: sync.order.fulfillment_state, capture: sync.capture } } : {}),
    },
  };
}

export async function cancelFulfillment(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const params = asRecord(request.params) ?? {};
  const orderId = textOf(params.order_id, 'order_id');
  const fulfillmentId = textOf(params.fulfillment_id, 'fulfillment_id');
  const sdk = ctx.sdk;
  let row = await loadFulfillment(sdk, orderId, fulfillmentId);

  if (row.status === 'canceled') {
    throw fail('conflict', 'fulfillment is already canceled', { reason: 'already_canceled' });
  }
  if (row.status !== 'pending') {
    throw fail('conflict', `fulfillment is ${String(row.status)}`, {
      reason: 'invalid_state',
      status: row.status,
    });
  }

  const counters = new Map(
    (await listAll(sdk, 'fulfilled_lines', { order_id: orderId })).map((entry) => [String(entry.order_line_id), entry]),
  );
  const lines = linesOf(row);

  try {
    await sdk.data.batch({
      operations: [
        {
          op: 'update',
          table: 'fulfillments',
          id: row.id,
          expected_version: row.version,
          patch: { status: 'canceled', canceled_at: nowIso() },
        },
        ...lines.map((line) => ({
          op: 'adjust' as const,
          table: 'fulfilled_lines',
          id: String(counters.get(line.order_line_id)?.id),
          require: [{ field: 'fulfilled_qty', op: 'gte' as const, value: line.quantity }],
          add: { fulfilled_qty: -line.quantity },
        })),
      ],
    });
  } catch (error) {
    if (isCode(error, 'version_conflict')) {
      row = await loadFulfillment(sdk, orderId, fulfillmentId);
      if (row.status === 'canceled') {
        throw fail('conflict', 'fulfillment is already canceled', { reason: 'already_canceled' });
      }
    }
    throw error;
  }

  row = await loadFulfillment(sdk, orderId, fulfillmentId);
  await sdk.events.emit('order.fulfillment_canceled', {
    order_id: orderId,
    fulfillment_id: fulfillmentId,
  });
  return { status: 200, body: { fulfillment: fulfillmentView(row) } };
}
