import type { Plain, PluginContext } from '#sdk';

export type Row = {
  id: string;
  version: number;
} & Record<string, Plain>;

export type FilterValue =
  | string
  | number
  | boolean
  | null
  | { eq?: string | number | boolean | null; in?: Array<string | number | boolean | null> };

export type Where = Record<string, FilterValue>;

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

export function nowIso(): string {
  return new Date().toISOString();
}

export function actorOf(request: Record<string, unknown>): string {
  const actor = request.actor as { id?: unknown } | undefined;
  return typeof actor?.id === 'string' && actor.id !== '' ? actor.id : 'staff';
}

export const isCode = (error: unknown, ...codes: string[]): boolean =>
  codes.includes((error as { code?: string } | null)?.code ?? '');

export function mapDataError(error: unknown): never {
  const code = (error as { code?: string })?.code;
  if (code === 'conflict' || code === 'version_conflict') {
    throw fail('conflict', (error as Error).message ?? 'conflict');
  }
  if (code === 'not_found') throw fail('not_found', (error as Error).message ?? 'not found');
  if (code === 'filter_not_allowed') {
    throw fail('filter_not_allowed', (error as Error).message ?? 'filter not allowed');
  }
  throw error;
}

export function limitOf(query: Record<string, unknown> | null | undefined): number {
  const raw = query?.limit;
  if (raw === undefined || raw === null || raw === '') return 50;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw fail('bad_input', 'limit must be a decimal string from 1 to 200');
  }
  const text = String(raw);
  if (!/^[1-9][0-9]{0,2}$/.test(text)) {
    throw fail('bad_input', 'limit must be a decimal string from 1 to 200');
  }
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1 || value > 200) {
    throw fail('bad_input', 'limit must be a decimal string from 1 to 200');
  }
  return value;
}

export async function listAll(ctx: PluginContext, table: string, where: Where = {}): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({
      table,
      where,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    items.push(...(page.items as Row[]));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}
