import type { Plain, PluginContext } from '#sdk';
import type { NormalizedAddress } from './address.ts';

export type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

export type Where = Record<string, string | number | boolean | null>;

export const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

export function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

export function textOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw fail('bad_input', `${label} must be a non-empty string`);
  return value.trim();
}

export function optionalText(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a string`);
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function onlyKeys(body: Record<string, Plain>, allowed: string[], label: string): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail('bad_input', `${label} must not include ${key}`);
  }
}

export function mapDataError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'conflict') throw fail('conflict', (error as Error).message ?? 'conflict');
  if (code === 'not_found') throw fail('not_found', (error as Error).message ?? 'not found');
  throw error;
}

const EMAIL_RE = /^[^@]+@[^@]+$/;

export function emailOf(value: unknown): string {
  const raw = textOf(value, 'email').toLowerCase();
  if (raw.length < 3 || raw.length > 254) throw fail('bad_input', 'email must be 3 to 254 characters');
  if (!EMAIL_RE.test(raw) || raw.split('@').length !== 2) {
    throw fail('bad_input', 'email must contain exactly one at-sign');
  }
  return raw;
}

export async function listAll(ctx: PluginContext, table: string, where: Where = {}): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await ctx.sdk.data.list({
      table,
      where,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...(page.items as Row[]));
    if (!page.next_cursor) break;
    cursor = page.next_cursor;
  }
  return items;
}

export async function loadCustomer(ctx: PluginContext, id: string): Promise<Row> {
  try {
    return (await ctx.sdk.data.get({ table: 'customers', id })) as Row;
  } catch (error) {
    if ((error as { code?: string })?.code === 'not_found') {
      throw fail('not_found', `customer ${id} was not found`);
    }
    throw error;
  }
}

export function addressPayload(
  address: NormalizedAddress,
  formatted: string,
  customerId: string,
): Record<string, Plain> {
  return {
    customer_id: customerId,
    first_name: address.first_name,
    last_name: address.last_name,
    company: address.company,
    line1: address.line1,
    line2: address.line2,
    city: address.city,
    region: address.region,
    postal_code: address.postal_code,
    country: address.country,
    phone: address.phone,
    formatted,
  };
}
