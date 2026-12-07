import type { Plain, PluginContext } from '#sdk';

export type { Plain };

export type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

export type Sdk = PluginContext['sdk'];

export type Where = Record<string, string | number | boolean | null>;

export type ReturnLine = {
  order_line_id: string;
  variant_id: string;
  title: string;
  sku: string;
  unit_price: string;
  quantity: number;
  reason_code: string;
  received_quantity: number | null;
  restock: boolean | null;
  restock_location: string | null;
  restock_status: null | 'pending' | 'done' | 'failed' | 'skipped';
};

export const MONEY = /^(0|[1-9][0-9]{0,18})$/;
export const REFUND_AMOUNT = /^[1-9][0-9]{0,18}$/;
export const REASONS = ['damaged', 'wrong_item', 'not_as_described', 'changed_mind', 'other'] as const;

const VIEW_KEYS = [
  'id',
  'order_id',
  'customer_id',
  'requested_by',
  'status',
  'currency',
  'lines',
  'note',
  'staff_note',
  'suggested_amount',
  'suggested_net_amount',
  'discount_total',
  'discount_code',
  'refund_amount',
  'credit_note_status',
  'credit_note_number',
  'credit_note_error',
  'requested_at',
  'approved_at',
  'received_at',
  'refunded_at',
  'closed_at',
  'anonymized',
  'created_at',
] as const;

export const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

export function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

export function textOf(value: unknown, label: string, max = 200): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw fail('bad_input', `${label} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw fail('bad_input', `${label} must be at most ${max} characters`);
  return trimmed;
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

export function returnView(row: Record<string, Plain>): Record<string, Plain> {
  const out: Record<string, Plain> = {};
  for (const key of VIEW_KEYS) {
    if (key in row) out[key] = row[key] as Plain;
  }
  return out;
}

/** Inclusive window: true at exactly days * 86_400_000 ms after placed_at. */
export function withinWindow(placedAt: string | null, days: number, nowMs: number): boolean {
  if (placedAt === null) return false;
  const placed = Date.parse(placedAt);
  if (!Number.isFinite(placed)) return false;
  return nowMs - placed <= days * 86_400_000;
}
