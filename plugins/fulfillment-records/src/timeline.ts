import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, listAll, loadOrder, type Row, textOf } from './common.ts';

type TimelineEntry = {
  at: string;
  source: 'order' | 'fulfillment' | 'refund' | 'note';
  kind: string;
  ref_id: string;
  actor: string | null;
  summary: Plain;
};

const SOURCE_CAP = 1000;

function parseLimit(query: Record<string, Plain>): number {
  if (query.limit === undefined || query.limit === null || query.limit === '') return 50;
  const raw = typeof query.limit === 'number' ? query.limit : Number(query.limit);
  if (!Number.isInteger(raw) || raw < 1) throw fail('bad_input', 'limit must be an integer from 1 to 100');
  return Math.min(raw, 100);
}

function parseBefore(query: Record<string, Plain>): string | null {
  if (query.before === undefined || query.before === null || query.before === '') return null;
  if (typeof query.before !== 'string') throw fail('bad_input', 'before must be a string');
  return query.before;
}

function entryKey(entry: TimelineEntry): string {
  return `${entry.source}:${entry.ref_id}`;
}

function compareEntries(a: TimelineEntry, b: TimelineEntry): number {
  const byAt = b.at.localeCompare(a.at);
  if (byAt !== 0) return byAt;
  return entryKey(b).localeCompare(entryKey(a));
}

function cursorOf(entry: TimelineEntry): string {
  return `${entry.at}|${entryKey(entry)}`;
}

function belowCursor(entry: TimelineEntry, before: string): boolean {
  const [at, key] = before.split('|');
  if (at === undefined || key === undefined) return true;
  if (entry.at !== at) return entry.at < at;
  return entryKey(entry) < key;
}

async function collectOrderChanges(
  ctx: PluginContext,
  orderId: string,
): Promise<{ items: TimelineEntry[]; truncated: boolean }> {
  const items: TimelineEntry[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 20; page += 1) {
    const result = (await ctx.sdk.plugins.call({
      plugin: 'orders',
      service: 'list_order_changes',
      input: { order_id: orderId, limit: 100, ...(cursor ? { cursor } : {}) },
    })) as { items: Array<Record<string, Plain>>; next_cursor: string | null };
    for (const item of result.items) {
      // Defensive skip: housekeeping index rows must never appear.
      if (item.kind === 'contact_index') continue;
      items.push({
        at: String(item.at ?? ''),
        source: 'order',
        kind: String(item.kind ?? ''),
        ref_id: String(item.id ?? ''),
        actor: typeof item.actor === 'string' ? item.actor : null,
        summary: (item.summary ?? {}) as Plain,
      });
      if (items.length >= SOURCE_CAP) return { items, truncated: true };
    }
    cursor = result.next_cursor;
    if (cursor === null) break;
  }
  return { items, truncated: false };
}

function fulfillmentEntries(rows: Row[]): TimelineEntry[] {
  const items: TimelineEntry[] = [];
  for (const row of rows) {
    const lines = Array.isArray(row.lines) ? row.lines : [];
    const lineSummary = {
      lines: lines.map((entry) => {
        const item = asRecord(entry) ?? {};
        return { order_line_id: item.order_line_id, quantity: item.quantity };
      }),
    };
    items.push({
      at: String(row.created_at),
      source: 'fulfillment',
      kind: 'fulfillment_created',
      ref_id: row.id,
      actor: typeof row.actor === 'string' ? row.actor : null,
      summary: lineSummary,
    });
    if (typeof row.shipped_at === 'string') {
      const shipped: Record<string, Plain> = { ...lineSummary };
      if (typeof row.carrier === 'string') shipped.carrier = row.carrier;
      if (typeof row.tracking_number === 'string') shipped.tracking_number = row.tracking_number;
      items.push({
        at: row.shipped_at,
        source: 'fulfillment',
        kind: 'fulfillment_shipped',
        ref_id: row.id,
        actor: null,
        summary: shipped,
      });
    }
    if (typeof row.delivered_at === 'string') {
      items.push({
        at: row.delivered_at,
        source: 'fulfillment',
        kind: 'fulfillment_delivered',
        ref_id: row.id,
        actor: null,
        summary: lineSummary,
      });
    }
    if (typeof row.canceled_at === 'string') {
      items.push({
        at: row.canceled_at,
        source: 'fulfillment',
        kind: 'fulfillment_canceled',
        ref_id: row.id,
        actor: null,
        summary: lineSummary,
      });
    }
  }
  return items;
}

export async function getTimeline(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const orderId = textOf(asRecord(request.params)?.order_id, 'order_id');
  const query = asRecord(request.query) ?? {};
  const limit = parseLimit(query);
  const before = parseBefore(query);
  await loadOrder(ctx, orderId);

  const orderPage = await collectOrderChanges(ctx, orderId);
  const fulfillments = await listAll(ctx.sdk, 'fulfillments', { order_id: orderId });
  const refunds = await listAll(ctx.sdk, 'refunds', { order_id: orderId });
  const notes = await listAll(ctx.sdk, 'order_notes', { order_id: orderId });

  let truncated =
    orderPage.truncated || fulfillments.length > SOURCE_CAP || refunds.length > SOURCE_CAP || notes.length > SOURCE_CAP;

  const fulfillmentItems = fulfillmentEntries(fulfillments.slice(0, SOURCE_CAP));
  if (fulfillments.length > SOURCE_CAP) truncated = true;

  const refundItems: TimelineEntry[] = refunds.slice(0, SOURCE_CAP).map((row) => ({
    at: String(row.created_at),
    source: 'refund' as const,
    kind: 'refund_created',
    ref_id: row.id,
    actor: typeof row.actor === 'string' ? row.actor : null,
    summary: { amount: row.amount, currency: row.currency },
  }));

  const noteItems: TimelineEntry[] = notes.slice(0, SOURCE_CAP).map((row) => ({
    at: String(row.created_at),
    source: 'note' as const,
    kind: 'note_added',
    ref_id: row.id,
    actor: typeof row.actor === 'string' ? row.actor : null,
    summary: { body: row.redacted === true ? '[redacted]' : row.body },
  }));

  let merged = [...orderPage.items, ...fulfillmentItems, ...refundItems, ...noteItems];
  merged.sort(compareEntries);
  if (before !== null) merged = merged.filter((entry) => belowCursor(entry, before));
  const page = merged.slice(0, limit);
  const last = page[page.length - 1];
  const nextBefore = merged.length > limit && last !== undefined ? cursorOf(last) : null;

  return {
    status: 200,
    body: {
      items: page,
      next_before: nextBefore,
      truncated,
    },
  };
}
