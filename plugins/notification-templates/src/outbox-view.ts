import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, mapDataError, type Row } from './common.ts';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;
  const n = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < 1) throw fail('bad_input', 'limit must be a positive integer');
  return Math.min(n, MAX_LIMIT);
}

function listItem(row: Row) {
  return {
    id: String(row.id),
    event_name: String(row.event_name),
    locale: String(row.locale),
    recipient_email: String(row.recipient_email),
    status: String(row.status),
    attempt: Number(row.attempt),
    warning: row.warning === null || row.warning === undefined ? null : String(row.warning),
    body_null: Boolean(row.body_null),
    sent_at: row.sent_at === null || row.sent_at === undefined ? null : String(row.sent_at),
    error: row.error === null || row.error === undefined ? null : String(row.error),
    redacted_at: row.redacted_at === null || row.redacted_at === undefined ? null : String(row.redacted_at),
    created_at: String(row.created_at),
  };
}

function detailItem(row: Row) {
  return {
    ...listItem(row),
    subject: row.subject === null || row.subject === undefined ? null : String(row.subject),
    body_html: row.body_html === null || row.body_html === undefined ? null : String(row.body_html),
    body_text: row.body_text === null || row.body_text === undefined ? null : String(row.body_text),
  };
}

export async function listOutbox(request: Record<string, Plain>, ctx: PluginContext) {
  const query = asRecord(request?.query) ?? {};
  const limit = parseLimit(query.limit);
  const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
  const status = typeof query.status === 'string' && query.status !== '' ? query.status : undefined;
  const eventName = typeof query.event_name === 'string' && query.event_name !== '' ? query.event_name : undefined;

  const where: Record<string, string> = {};
  if (status !== undefined) where.status = status;
  if (eventName !== undefined) where.event_name = eventName;

  let page: Awaited<ReturnType<PluginContext['sdk']['data']['list']>>;
  try {
    page = await ctx.sdk.data.list({
      table: 'notification_outbox',
      ...(Object.keys(where).length > 0 ? { where } : {}),
      limit,
      ...(cursor !== undefined ? { cursor } : {}),
      order_by: { column: 'id', direction: 'desc' },
    });
  } catch (error) {
    mapDataError(error);
  }

  return {
    status: 200,
    body: {
      items: (page.items as Row[]).map(listItem),
      next_cursor: page.next_cursor ?? null,
    },
  };
}

export async function getOutboxRow(request: Record<string, Plain>, ctx: PluginContext) {
  const params = asRecord(request?.params) ?? {};
  const id = params.id;
  if (typeof id !== 'string' || id === '') throw fail('bad_input', 'id is required');
  let row: Row;
  try {
    row = (await ctx.sdk.data.get({ table: 'notification_outbox', id })) as Row;
  } catch (error) {
    mapDataError(error);
  }
  return { status: 200, body: detailItem(row) };
}
