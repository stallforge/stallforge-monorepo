import type { Plain, PluginContext } from '#sdk';
import { fail, mapHostError, mapStatus } from './errors.ts';

const URL_SEND = 'https://api.resend.com/emails';
const TIMEOUT_MS = 10_000;
const EMAIL_RE = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const SUBJECT_MAX = 300;
const BODY_MAX = 200_000;
const PROVIDER_ID_MAX = 200;

type Row = {
  id: string;
  version: number;
  created_at: string;
  updated_at: string;
} & Record<string, Plain>;

type Message = {
  to: string;
  subject: string;
  bodyText: string;
  bodyHtml: string | null;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function hasControlBreak(value: string): boolean {
  return value.includes('\r') || value.includes('\n');
}

export function validate(input: unknown): Message {
  const obj = asRecord(input);
  if (obj === null) throw fail('bad_input', 'send input must be an object');
  if (obj.channel !== 'email') throw fail('bad_input', 'channel must be email');

  const to = obj.to;
  if (typeof to !== 'string' || to.length === 0 || to.length > 254 || !EMAIL_RE.test(to) || hasControlBreak(to)) {
    throw fail('bad_input', 'to must be a single email address');
  }

  let subject = '';
  if (obj.subject === null || obj.subject === undefined) {
    subject = '';
  } else if (typeof obj.subject === 'string') {
    subject = obj.subject;
  } else {
    throw fail('bad_input', 'subject must be a string or null');
  }
  if (hasControlBreak(subject) || subject.length > SUBJECT_MAX) {
    throw fail('bad_input', 'subject is not valid');
  }

  const bodyText = obj.body_text;
  if (typeof bodyText !== 'string' || bodyText.length === 0 || bodyText.length > BODY_MAX) {
    throw fail('bad_input', 'body_text must be a non-empty string within the size limit');
  }

  let bodyHtml: string | null = null;
  if (obj.body_html === null || obj.body_html === undefined) {
    bodyHtml = null;
  } else if (typeof obj.body_html === 'string') {
    if (obj.body_html.length > BODY_MAX) throw fail('bad_input', 'body_html exceeds the size limit');
    bodyHtml = obj.body_html;
  } else {
    throw fail('bad_input', 'body_html must be a string or null');
  }

  return { to, subject, bodyText, bodyHtml };
}

function readFromAddress(value: unknown): string {
  if (typeof value !== 'string' || value.length < 3 || !value.includes('@') || hasControlBreak(value)) {
    throw fail('not_configured', 'from_address must be set');
  }
  return value;
}

function readReplyTo(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return null;
  return value;
}

function readRetentionDays(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  return 30;
}

export function buildBody(from: string, replyTo: string | null, message: Message): string {
  const payload: Record<string, unknown> = {
    from,
    to: [message.to],
    subject: message.subject,
    text: message.bodyText,
  };
  if (message.bodyHtml !== null) payload.html = message.bodyHtml;
  if (replyTo !== null) payload.reply_to = replyTo;
  return JSON.stringify(payload);
}

function parseProviderId(bodyText: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const id = (parsed as { id?: unknown }).id;
  if (typeof id !== 'string' || id.length === 0 || id.length > PROVIDER_ID_MAX) return null;
  return id;
}

async function idempotencyKey(ctx: PluginContext, from: string, message: Message): Promise<string> {
  const hex = await ctx.sdk.crypto.sha256({
    data_text: [from, message.to, message.subject, message.bodyText, message.bodyHtml ?? ''].join('\u0000'),
  });
  return `sf-${hex}`;
}

export async function sendMessage(ctx: PluginContext, input: unknown): Promise<Plain> {
  const message = validate(input);
  const from = readFromAddress(await ctx.sdk.settings.get('from_address'));
  const replyTo = readReplyTo(await ctx.sdk.settings.get('reply_to'));
  const retentionDays = readRetentionDays(await ctx.sdk.settings.get('delivery_retention_days'));
  const body = buildBody(from, replyTo, message);
  const key = await idempotencyKey(ctx, from, message);

  let result: Awaited<ReturnType<PluginContext['sdk']['network']['fetch']>>;
  try {
    result = await ctx.sdk.network.fetch(URL_SEND, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer {{secret.api_key}}',
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': key,
      },
      body,
      timeout_ms: TIMEOUT_MS,
      response: 'text',
    });
  } catch (error) {
    const mapped = mapHostError(error);
    if (mapped !== null) throw mapped;
    throw error;
  }

  if (result.status < 200 || result.status >= 300) {
    throw mapStatus(result.status);
  }

  const providerId = parseProviderId(result.body_text);
  if (providerId === null) {
    throw fail('unavailable', 'the email API answer was not understood');
  }

  const now = Date.now();
  const pruneAfter = new Date(now + retentionDays * 86_400_000).toISOString();
  const row = (await ctx.sdk.data.insert({
    table: 'deliveries',
    row: {
      status: 'sent',
      reason: null,
      provider_id: providerId,
      prune_after: pruneAfter,
    },
  })) as Row;

  return { message_id: String(row.id), status: 'sent' };
}

export { fail };
