import type { Plain, PluginContext } from '#sdk';

export type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

export type Sdk = PluginContext['sdk'];

export type Where = Record<string, string | number | boolean | null>;

export type OrderLine = { id: string; sku: string | null; title: string; quantity: number };

export type OrderForStaff = {
  id: string;
  number: string | null;
  state: string;
  payment_state: string;
  fulfillment_state: string;
  currency: string;
  customer_id: string | null;
  lines: OrderLine[];
};

export const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

export function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

export function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${label} must be a non-empty string`);
  }
  return value.trim();
}

export function optionalText(value: unknown, label: string, max = 200): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a string`);
  const trimmed = value.trim();
  if (trimmed === '') return null;
  if (trimmed.length > max) throw fail('bad_input', `${label} must be at most ${max} characters`);
  return trimmed;
}

export function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`);
  }
}

export function headersOf(request: Record<string, Plain>): Record<string, string> {
  const raw = asRecord(request.headers) ?? {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') out[key.toLowerCase()] = value;
  }
  return out;
}

export function idempotencyKeyOf(request: Record<string, Plain>): string {
  const key = headersOf(request)['idempotency-key'];
  if (!key) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
  return key;
}

export function actorOf(request: Record<string, unknown>): string {
  const actor = request.actor as { id?: unknown } | undefined;
  return typeof actor?.id === 'string' && actor.id !== '' ? actor.id : 'staff';
}

export const isCode = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as { code?: string } | null)?.code ?? '');

export function batchIndexOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null || !('details' in error)) return null;
  const details = (error as { details?: { batch_index?: unknown } }).details;
  if (typeof details !== 'object' || details === null) return null;
  return typeof details.batch_index === 'number' ? details.batch_index : null;
}

export async function listAll(sdk: Sdk, table: string, where: Where = {}): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await sdk.data.list({
      table,
      where,
      limit: 200,
      cursor,
    });
    items.push(...(page.items as Row[]));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

export async function loadFulfillment(sdk: Sdk, orderId: string, id: string): Promise<Row> {
  let row: Row;
  try {
    row = (await sdk.data.get({ table: 'fulfillments', id })) as Row;
  } catch (error) {
    if (isCode(error, 'not_found')) throw fail('not_found', `fulfillment ${id} was not found`);
    throw error;
  }
  if (String(row.order_id) !== orderId) {
    throw fail('not_found', `fulfillment ${id} was not found`);
  }
  return row;
}

export async function loadOrder(ctx: PluginContext, orderId: string): Promise<OrderForStaff> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const result = (await ctx.sdk.plugins.call({
        plugin: 'orders',
        service: 'get_order_for_staff',
        input: { order_id: orderId },
      })) as { order: OrderForStaff };
      return result.order;
    } catch (error) {
      lastError = error;
      if (isCode(error, 'not_found')) throw fail('not_found', `order ${orderId} was not found`);
      // The in-memory host shares one nested-call counter across concurrent routes; retry depth pressure.
      if (isCode(error, 'unavailable') && attempt < 7) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

export function nowIso(): string {
  return new Date().toISOString();
}
