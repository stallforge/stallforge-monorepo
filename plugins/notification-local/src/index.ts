import type { Plain, PluginContext, PluginModule } from '#sdk';

const CHANNEL = 'feed';
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_BODY_BYTES = 16_384;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function capUtf8(value: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = encoder.encode(value);
  if (bytes.byteLength <= maxBytes) return { text: value, truncated: false };
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return { text: decoder.decode(bytes.subarray(0, end)), truncated: true };
}

function parseLimit(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;
  const n = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < 1) throw fail('bad_input', 'limit must be a positive integer');
  return Math.min(n, MAX_LIMIT);
}

function mapError(error: unknown): never {
  const err = error as { code?: string; message?: string };
  if (err?.code === 'not_found') throw fail('not_found', 'message was not found');
  if (err?.code === 'bad_cursor') throw fail('bad_cursor', err.message ?? 'cursor is not valid');
  if (err?.code === 'bad_input') throw fail('bad_input', err.message ?? 'invalid input');
  throw error;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async describe(_input: Record<string, unknown>, _ctx: PluginContext) {
    return { channels: [CHANNEL] };
  },

  async send(input: Record<string, unknown>, ctx: PluginContext) {
    const obj = asRecord(input);
    if (obj === null) throw fail('bad_input', 'send input must be an object');
    const channel = obj.channel;
    if (channel !== CHANNEL) throw fail('bad_input', `channel must be "${CHANNEL}"`);
    const to = obj.to;
    if (typeof to !== 'string' || to.trim().length === 0) throw fail('bad_input', 'to must be a non-empty string');
    const subject = obj.subject === undefined || obj.subject === null ? null : obj.subject;
    if (subject !== null && typeof subject !== 'string') throw fail('bad_input', 'subject must be a string or null');
    const bodyTextRaw = obj.body_text;
    if (typeof bodyTextRaw !== 'string') throw fail('bad_input', 'body_text must be a string');
    const bodyHtmlRaw = obj.body_html === undefined || obj.body_html === null ? null : obj.body_html;
    if (bodyHtmlRaw !== null && typeof bodyHtmlRaw !== 'string') {
      throw fail('bad_input', 'body_html must be a string or null');
    }

    const cappedText = capUtf8(bodyTextRaw, MAX_BODY_BYTES);
    const cappedHtml = bodyHtmlRaw === null ? null : capUtf8(bodyHtmlRaw, MAX_BODY_BYTES);
    const bodyTruncated = cappedText.truncated || (cappedHtml?.truncated ?? false);

    const row = (await ctx.sdk.data.insert({
      table: 'messages',
      row: {
        channel: CHANNEL,
        recipient: to,
        subject,
        body_text: cappedText.text,
        body_html: cappedHtml?.text ?? null,
        body_truncated: bodyTruncated,
        status: 'delivered',
      },
    })) as Row;

    return { message_id: String(row.id), status: String(row.status) };
  },

  async getStatus(input: Record<string, unknown>, ctx: PluginContext) {
    const obj = asRecord(input);
    const id = obj?.message_id;
    if (typeof id !== 'string' || id === '') throw fail('not_found', 'message was not found');
    let row: Row;
    try {
      row = (await ctx.sdk.data.get({ table: 'messages', id })) as Row;
    } catch (error) {
      mapError(error);
    }
    return { status: String(row.status), reason: null };
  },

  async getFeed(request: Record<string, Plain>, ctx: PluginContext) {
    const query = asRecord(request?.query) ?? {};
    const limit = parseLimit(query.limit);
    const cursor = typeof query.cursor === 'string' && query.cursor !== '' ? query.cursor : undefined;
    const to = typeof query.to === 'string' && query.to !== '' ? query.to : undefined;

    let page: Awaited<ReturnType<PluginContext['sdk']['data']['list']>>;
    try {
      page = await ctx.sdk.data.list({
        table: 'messages',
        ...(to !== undefined ? { where: { recipient: to } } : {}),
        limit,
        ...(cursor !== undefined ? { cursor } : {}),
        order_by: { column: 'id', direction: 'desc' },
      });
    } catch (error) {
      mapError(error);
    }

    const items = (page.items as Row[]).map((row) => ({
      id: String(row.id),
      channel: String(row.channel),
      to: String(row.recipient),
      subject: row.subject === null || row.subject === undefined ? null : String(row.subject),
      body_text: String(row.body_text),
      body_html: row.body_html === null || row.body_html === undefined ? null : String(row.body_html),
      truncated: Boolean(row.body_truncated),
      status: String(row.status),
      created_at: String(row.created_at),
    }));

    return {
      status: 200,
      body: {
        items,
        next_cursor: page.next_cursor ?? null,
      },
    };
  },
};
