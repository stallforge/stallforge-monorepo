import type { Plain } from '#sdk';
import { fail, listAll, type OrdersSdk, type Row } from './transitions.ts';
import { codeOf, text } from './types.ts';

function bodyOf(input: unknown, allowed: string[]): Record<string, Plain> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw fail('bad_input', 'input must be an object');
  }
  const obj = input as Record<string, Plain>;
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw fail('bad_input', `input must not include ${key}`);
  }
  return obj;
}

function requiredText(body: Record<string, Plain>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${key} must be a non-empty string`);
  }
  return value.trim();
}

const money = (value: unknown): string => String(value ?? 0);

function summaryOf(row: Row): Record<string, Plain> {
  return {
    id: row.id,
    number: typeof row.number === 'string' ? row.number : null,
    state: text(row, 'state'),
    payment_state: text(row, 'payment_state'),
    fulfillment_state: text(row, 'fulfillment_state'),
    currency: text(row, 'currency'),
    subtotal: money(row.subtotal),
    shipping_total: money(row.shipping_total),
    tax_total: money(row.tax_total),
    // A legacy row created before discount columns existed has null, which reads as 0.
    discount_total: money(row.discount_total),
    discount_code: typeof row.discount_code === 'string' ? row.discount_code : null,
    total: money(row.total),
    placed_at: typeof row.placed_at === 'string' ? row.placed_at : null,
  };
}

export async function listByCustomer(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['customer_id', 'limit', 'cursor']);
  const customerId = requiredText(body, 'customer_id');
  let limit = 20;
  if (body.limit !== undefined) {
    if (typeof body.limit !== 'number' || !Number.isInteger(body.limit) || body.limit < 1 || body.limit > 50) {
      throw fail('bad_input', 'limit must be 1 to 50');
    }
    limit = body.limit;
  }
  let cursor: string | null = null;
  if (body.cursor !== undefined && body.cursor !== null) {
    if (typeof body.cursor !== 'string' || body.cursor === '') {
      throw fail('bad_input', 'cursor must be a non-empty string');
    }
    cursor = body.cursor;
  }
  const page = await sdk.data.list({
    table: 'orders',
    where: { customer_id: customerId },
    order_by: { column: 'id', direction: 'desc' },
    limit,
    cursor,
  });
  return {
    items: page.items.filter((row) => text(row, 'state') !== 'draft').map(summaryOf),
    next_cursor: page.next_cursor,
  };
}

export async function getOrderForCustomer(sdk: OrdersSdk, input: Record<string, Plain>): Promise<Plain> {
  const body = bodyOf(input, ['customer_id', 'order_id']);
  const customerId = requiredText(body, 'customer_id');
  const orderId = requiredText(body, 'order_id');
  const order = await sdk.data.get({ table: 'orders', id: orderId }).catch((error: unknown) => {
    if (codeOf(error) === 'not_found') return null;
    throw error;
  });
  // Return the same error for missing, draft and foreign orders so ids cannot be probed.
  if (order === null || text(order, 'state') === 'draft' || order.customer_id !== customerId) {
    throw fail('not_found', 'order not found');
  }
  const lines = await listAll(sdk, { table: 'order_lines', where: { order_id: order.id } });
  return {
    order: {
      ...summaryOf(order),
      email: typeof order.email === 'string' ? order.email : null,
      ship_to: (order.ship_to ?? null) as Plain,
      billing_address: (order.billing_address ?? null) as Plain,
      lines: lines.map((line) => ({
        title: text(line, 'title'),
        sku: text(line, 'sku'),
        unit_price: money(line.unit_price),
        quantity: Number(line.quantity),
        line_total: money(line.line_total),
        currency: text(line, 'currency'),
      })),
    },
  };
}
