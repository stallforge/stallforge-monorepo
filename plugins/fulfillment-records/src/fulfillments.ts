import type { Plain, PluginContext } from '#sdk';
import {
  actorOf,
  asRecord,
  batchIndexOf,
  fail,
  idempotencyKeyOf,
  isCode,
  listAll,
  loadOrder,
  type OrderForStaff,
  onlyKeys,
  optionalText,
  type Row,
  type Sdk,
  textOf,
} from './common.ts';

type FulfillmentItem = { order_line_id: string; quantity: number };

const BODY_KEYS = [
  'items',
  'location_id',
  'shipping_method',
  'carrier',
  'tracking_number',
  'tracking_url',
  'provider_data',
] as const;

function parseItems(value: unknown): FulfillmentItem[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20) {
    throw fail('bad_input', 'items must be an array of 1 to 20 entries');
  }
  const seen = new Set<string>();
  const items: FulfillmentItem[] = [];
  for (const entry of value) {
    const row = asRecord(entry);
    if (row === null) throw fail('bad_input', 'each item must be an object');
    onlyKeys(row, ['order_line_id', 'quantity'], 'item');
    const orderLineId = textOf(row.order_line_id, 'order_line_id');
    if (seen.has(orderLineId)) {
      throw fail('bad_input', `order_line_id ${orderLineId} appears more than once`);
    }
    seen.add(orderLineId);
    if (typeof row.quantity !== 'number' || !Number.isInteger(row.quantity)) {
      throw fail('bad_input', 'quantity must be an integer');
    }
    if (row.quantity < 1 || row.quantity > 1_000_000) {
      throw fail('bad_input', 'quantity must be 1 to 1000000');
    }
    items.push({ order_line_id: orderLineId, quantity: row.quantity });
  }
  return items;
}

function parseProviderData(value: unknown): Record<string, Plain> | null {
  if (value === undefined || value === null) return null;
  const record = asRecord(value);
  if (record === null) throw fail('bad_input', 'provider_data must be an object');
  const encoded = JSON.stringify(record);
  if (encoded.length > 4096) throw fail('bad_input', 'provider_data must be at most 4096 bytes');
  return record;
}

function parseTrackingUrl(value: unknown): string | null {
  const url = optionalText(value, 'tracking_url', 2000);
  if (url === null) return null;
  if (!url.startsWith('https://')) throw fail('bad_input', 'tracking_url must start with https://');
  return url;
}

export function fulfillmentView(row: Row): Record<string, Plain> {
  return {
    id: row.id,
    order_id: row.order_id,
    status: row.status,
    lines: row.lines,
    location_id: row.location_id ?? null,
    shipping_method: row.shipping_method ?? null,
    carrier: row.carrier ?? null,
    tracking_number: row.tracking_number ?? null,
    tracking_url: row.tracking_url ?? null,
    provider_data: row.provider_data ?? null,
    shipped_at: row.shipped_at ?? null,
    delivered_at: row.delivered_at ?? null,
    canceled_at: row.canceled_at ?? null,
    created_at: row.created_at,
  };
}

async function findByOpKey(sdk: Sdk, orderId: string, opKey: string): Promise<Row | null> {
  const rows = await listAll(sdk, 'fulfillments', { order_id: orderId });
  return rows.find((row) => String(row.op_key) === opKey) ?? null;
}

async function overFulfillmentError(sdk: Sdk, orderId: string, item: FulfillmentItem): Promise<never> {
  const counters = await listAll(sdk, 'fulfilled_lines', { order_id: orderId });
  const counter = counters.find((row) => String(row.order_line_id) === item.order_line_id);
  const ordered = typeof counter?.ordered_qty === 'number' ? counter.ordered_qty : 0;
  const fulfilled = typeof counter?.fulfilled_qty === 'number' ? counter.fulfilled_qty : 0;
  throw fail('conflict', `order line ${item.order_line_id} would exceed ordered quantity`, {
    reason: 'over_fulfillment',
    order_line_id: item.order_line_id,
    ordered_qty: ordered,
    fulfilled_qty: fulfilled,
    remaining: Math.max(0, ordered - fulfilled),
  });
}

export async function createFulfillment(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const sdk = ctx.sdk;
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  const opKey = idempotencyKeyOf(request);
  const body = asRecord(request.body);
  if (body === null) throw fail('bad_input', 'a JSON object body is required');
  onlyKeys(body, [...BODY_KEYS], 'body');
  const items = parseItems(body.items);
  const order: OrderForStaff = await loadOrder(ctx, orderId);
  if (order.state !== 'open') {
    throw fail('conflict', `order ${orderId} is ${order.state}`, {
      reason: 'order_not_fulfillable',
      state: order.state,
    });
  }
  const ordered = new Map(order.lines.map((line) => [line.id, line.quantity]));
  for (const item of items) {
    if (!ordered.has(item.order_line_id)) {
      throw fail('bad_input', `order line ${item.order_line_id} is not on this order`, {
        reason: 'line_not_found',
        order_line_id: item.order_line_id,
      });
    }
  }

  const locationId = optionalText(body.location_id, 'location_id');
  const shippingMethod = optionalText(body.shipping_method, 'shipping_method');
  const carrier = optionalText(body.carrier, 'carrier');
  const trackingNumber = optionalText(body.tracking_number, 'tracking_number');
  const trackingUrl = parseTrackingUrl(body.tracking_url);
  const providerData = parseProviderData(body.provider_data);

  await sdk.data.batch({
    operations: items.map((item) => ({
      op: 'insert_if_absent' as const,
      table: 'fulfilled_lines',
      key: ['order_id', 'order_line_id'],
      row: {
        order_id: orderId,
        order_line_id: item.order_line_id,
        ordered_qty: ordered.get(item.order_line_id) ?? 0,
        fulfilled_qty: 0,
      },
    })),
  });

  const counters = new Map(
    (await listAll(sdk, 'fulfilled_lines', { order_id: orderId })).map((row) => [String(row.order_line_id), row]),
  );

  const operations = [
    {
      op: 'insert' as const,
      table: 'fulfillments',
      row: {
        order_id: orderId,
        op_key: opKey,
        status: 'pending',
        lines: items,
        location_id: locationId,
        shipping_method: shippingMethod,
        carrier,
        tracking_number: trackingNumber,
        tracking_url: trackingUrl,
        provider_data: providerData,
        actor: actorOf(request as Record<string, unknown>),
      },
    },
    ...items.map((item) => ({
      op: 'adjust' as const,
      table: 'fulfilled_lines',
      id: String(counters.get(item.order_line_id)?.id),
      require: [
        {
          field: 'fulfilled_qty',
          op: 'lte' as const,
          value: (ordered.get(item.order_line_id) ?? 0) - item.quantity,
        },
      ],
      add: { fulfilled_qty: item.quantity },
    })),
  ];

  try {
    const result = await sdk.data.batch({
      operations,
      preconditions: [{ kind: 'row_absent', table: 'order_holds', key: { order_id: orderId } }],
    });
    const inserted = result.results[0] as Row;
    await sdk.events.emit('order.fulfillment_created', {
      order_id: orderId,
      fulfillment_id: inserted.id,
    });
    return { status: 201, body: fulfillmentView(inserted) };
  } catch (error) {
    if (isCode(error, 'conflict')) {
      const existing = await findByOpKey(sdk, orderId, opKey);
      if (existing !== null) {
        return { status: 200, body: { ...fulfillmentView(existing), replayed: true } };
      }
    }
    if (isCode(error, 'precondition_failed')) {
      const batchIndex = batchIndexOf(error);
      if (batchIndex !== null && batchIndex >= 1 && batchIndex <= items.length) {
        const item = items[batchIndex - 1];
        if (item !== undefined) await overFulfillmentError(sdk, orderId, item);
      }
      const holds = await listAll(sdk, 'order_holds', { order_id: orderId });
      if (holds.length > 0) {
        throw fail('conflict', `order ${orderId} is canceling`, { reason: 'order_canceling' });
      }
    }
    throw error;
  }
}

export async function listFulfillments(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  await loadOrder(ctx, orderId);
  const fulfillments = await listAll(ctx.sdk, 'fulfillments', { order_id: orderId });
  fulfillments.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const counters = await listAll(ctx.sdk, 'fulfilled_lines', { order_id: orderId });
  const lines = counters.map((row) => ({
    order_line_id: String(row.order_line_id),
    ordered_qty: Number(row.ordered_qty),
    fulfilled_qty: Number(row.fulfilled_qty),
  }));
  return {
    status: 200,
    body: {
      items: fulfillments.map(fulfillmentView),
      lines,
    },
  };
}
