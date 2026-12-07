import type { Plain, PluginContext } from '#sdk';
import type { Row } from './common.ts';

export const REMOVED = '[removed]';

export function redactText(text: string | null, values: string[]): string | null {
  if (text === null) return null;
  let out = text;
  for (const value of values) {
    if (value === '') continue;
    out = out.split(value).join(REMOVED);
  }
  return out;
}

export function redactPatch(row: Row, now: string): Record<string, Plain> | null {
  const values = row.redact_values;
  if (!Array.isArray(values) || values.length === 0) return null;
  const strings = values.filter((value): value is string => typeof value === 'string');
  if (strings.length === 0) return null;
  return {
    subject: redactText(row.subject === null || row.subject === undefined ? null : String(row.subject), strings),
    body_html: redactText(
      row.body_html === null || row.body_html === undefined ? null : String(row.body_html),
      strings,
    ),
    body_text: redactText(
      row.body_text === null || row.body_text === undefined ? null : String(row.body_text),
      strings,
    ),
    redact_values: null,
    redact_after: null,
    redacted_at: now,
  };
}

export async function redactOutboxJob(_input: unknown, ctx: PluginContext): Promise<Plain> {
  const nowIso = new Date().toISOString();
  const page = await ctx.sdk.data.list({
    table: 'notification_outbox',
    where: { redact_after: { lte: nowIso } },
    order_by: { column: 'redact_after', direction: 'asc' },
    limit: 200,
  });

  let redacted = 0;
  for (const item of page.items) {
    const row = item as Row;
    const patch = redactPatch(row, nowIso);
    if (patch === null) continue;
    const status = String(row.status);
    if (status === 'pending' || status === 'sending') {
      patch.status = 'expired';
      patch.next_attempt_at = null;
    }
    try {
      await ctx.sdk.data.update({
        table: 'notification_outbox',
        id: String(row.id),
        patch,
        expected_version: Number(row.version),
      });
      redacted += 1;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'version_conflict' || code === 'conflict') continue;
      throw error;
    }
  }
  return { redacted };
}
