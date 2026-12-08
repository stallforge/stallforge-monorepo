import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, isCode, limitOf, mapDataError, nowIso, textOf } from './common.ts';

export type LedgerKind =
  | 'erasure_received'
  | 'erasure_blocked'
  | 'erasure_dispatched'
  | 'erasure_plugin_reported'
  | 'erasure_completed'
  | 'consent_granted'
  | 'consent_withdrawn'
  | 'policy_set'
  | 'hold_placed'
  | 'hold_released';

export type LedgerEntry = {
  kind: LedgerKind;
  customer_id?: string | null;
  request_id?: string | null;
  actor?: string | null;
  details?: Record<string, Plain>;
};

export type LedgerFilter = {
  kind?: string;
  customer_id?: string;
  request_id?: string;
  from?: string;
  to?: string;
  order?: 'asc' | 'desc';
  limit: number;
  cursor?: string;
};

const INSTANT_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,16}Z$/;

// Ids and codes only. Never an email address, a name or free text.
export async function appendLedger(ctx: PluginContext, entry: LedgerEntry): Promise<void> {
  await ctx.sdk.data.insert({
    table: 'privacy_ledger',
    row: {
      kind: entry.kind,
      customer_id: entry.customer_id ?? null,
      request_id: entry.request_id ?? null,
      actor: entry.actor ?? null,
      occurred_at: nowIso(),
      details: entry.details ?? {},
    },
  });
  const target = entry.request_id ?? entry.customer_id ?? null;
  await ctx.sdk.audit.record({
    action: `privacy.${entry.kind}`,
    ...(target !== null ? { target } : {}),
    details: { customer_id: entry.customer_id ?? null },
  });
}

export async function listLedgerEntries(ctx: PluginContext, filter: LedgerFilter) {
  const where: Record<string, string | { gte?: string; lte?: string }> = {};
  if (filter.kind) where.kind = filter.kind;
  if (filter.customer_id) where.customer_id = filter.customer_id;
  if (filter.request_id) where.request_id = filter.request_id;
  if (filter.from || filter.to) {
    where.occurred_at = {
      ...(filter.from ? { gte: filter.from } : {}),
      ...(filter.to ? { lte: filter.to } : {}),
    };
  }
  return ctx.sdk.data.list({
    table: 'privacy_ledger',
    where,
    order_by: { column: 'occurred_at', direction: filter.order ?? 'asc' },
    limit: filter.limit,
    ...(filter.cursor ? { cursor: filter.cursor } : {}),
  });
}

function instantOf(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const text = textOf(value, label);
  if (!INSTANT_RE.test(text)) throw fail('bad_input', `${label} must be an ISO instant`);
  return text;
}

export async function listLedger(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const query = asRecord(request.query) ?? {};
  const orderRaw = query.order;
  let order: 'asc' | 'desc' = 'asc';
  if (orderRaw !== undefined && orderRaw !== null && orderRaw !== '') {
    const text = textOf(orderRaw, 'order');
    if (text !== 'asc' && text !== 'desc') throw fail('bad_input', 'order must be asc or desc');
    order = text;
  }
  const filter: LedgerFilter = {
    limit: limitOf(query),
    order,
  };
  if (query.kind !== undefined && query.kind !== null && query.kind !== '') {
    filter.kind = textOf(query.kind, 'kind');
  }
  if (query.customer_id !== undefined && query.customer_id !== null && query.customer_id !== '') {
    filter.customer_id = textOf(query.customer_id, 'customer_id');
  }
  if (query.request_id !== undefined && query.request_id !== null && query.request_id !== '') {
    filter.request_id = textOf(query.request_id, 'request_id');
  }
  filter.from = instantOf(query.from, 'from');
  filter.to = instantOf(query.to, 'to');
  if (typeof query.cursor === 'string' && query.cursor !== '') filter.cursor = query.cursor;

  try {
    const page = await listLedgerEntries(ctx, filter);
    return {
      status: 200,
      body: { items: page.items, next_cursor: page.next_cursor },
    } as Plain;
  } catch (error) {
    if (isCode(error, 'filter_not_allowed')) {
      throw fail('filter_not_allowed', (error as Error).message ?? 'filter not allowed');
    }
    mapDataError(error);
  }
}
