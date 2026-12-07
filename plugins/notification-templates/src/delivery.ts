import type { Plain, PluginContext } from '#sdk';
import { CHANNEL, numberSetting, type Row } from './common.ts';
import { redactPatch } from './redact.ts';

const CLAIM_SECONDS = 300;
const BACKOFF_CAP_SECONDS = 3600;
const NO_PROVIDER_DELAY_SECONDS = 300;

function errorCode(error: unknown): string {
  const code = (error as { code?: string })?.code;
  return typeof code === 'string' && code !== '' ? code : 'unavailable';
}

async function failedAttempt(ctx: PluginContext, claimed: Row, now: Date, code: string): Promise<void> {
  const attempts = Number(claimed.attempt);
  const maxAttempts = await numberSetting(ctx, 'max_attempts', 5);
  const retryBase = await numberSetting(ctx, 'retry_base_seconds', 60);
  if (attempts >= maxAttempts) {
    await ctx.sdk.data.update({
      table: 'notification_outbox',
      id: String(claimed.id),
      patch: { status: 'failed', next_attempt_at: null, error: code },
      expected_version: Number(claimed.version),
    });
    return;
  }
  const delay = Math.min(retryBase * 2 ** (attempts - 1), BACKOFF_CAP_SECONDS);
  await ctx.sdk.data.update({
    table: 'notification_outbox',
    id: String(claimed.id),
    patch: {
      status: 'pending',
      next_attempt_at: new Date(now.getTime() + delay * 1000).toISOString(),
      error: code,
    },
    expected_version: Number(claimed.version),
  });
}

export async function deliverOutboxJob(_input: unknown, ctx: PluginContext): Promise<Plain> {
  const now = new Date();
  const nowIso = now.toISOString();
  const page = await ctx.sdk.data.list({
    table: 'notification_outbox',
    where: {
      status: { in: ['pending', 'sending'] },
      next_attempt_at: { lte: nowIso },
    },
    order_by: { column: 'next_attempt_at', direction: 'asc' },
    limit: 50,
  });

  let processed = 0;
  for (const item of page.items) {
    const row = item as Row;
    if (row.body_null === true) continue;
    if (row.subject === null || row.subject === undefined) continue;
    if (row.body_text === null || row.body_text === undefined || String(row.body_text) === '') continue;

    if (typeof row.redact_after === 'string' && row.redact_after !== '') {
      const deadline = Date.parse(row.redact_after);
      if (Number.isFinite(deadline) && deadline <= now.getTime()) {
        const patch = redactPatch(row, nowIso) ?? {
          redact_values: null,
          redact_after: null,
          redacted_at: nowIso,
        };
        try {
          await ctx.sdk.data.update({
            table: 'notification_outbox',
            id: String(row.id),
            patch: { ...patch, status: 'expired', next_attempt_at: null },
            expected_version: Number(row.version),
          });
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code === 'version_conflict' || code === 'conflict') continue;
          throw error;
        }
        processed += 1;
        continue;
      }
    }

    let claimed: Row;
    try {
      claimed = (await ctx.sdk.data.update({
        table: 'notification_outbox',
        id: String(row.id),
        patch: {
          status: 'sending',
          attempt: Number(row.attempt) + 1,
          next_attempt_at: new Date(now.getTime() + CLAIM_SECONDS * 1000).toISOString(),
        },
        expected_version: Number(row.version),
      })) as Row;
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'version_conflict' || code === 'conflict') continue;
      throw error;
    }

    try {
      const answer = (await ctx.sdk.slots.call({
        slot: 'notification',
        handler: 'send',
        input: {
          channel: CHANNEL,
          to: String(claimed.recipient_email),
          subject: String(claimed.subject),
          body_text: String(claimed.body_text),
          body_html: claimed.body_html === null || claimed.body_html === undefined ? null : String(claimed.body_html),
        },
      })) as { status?: string; message_id?: unknown };

      const status = answer?.status;
      if (status === 'queued' || status === 'sent' || status === 'delivered') {
        const redacted = redactPatch(claimed, nowIso);
        await ctx.sdk.data.update({
          table: 'notification_outbox',
          id: String(claimed.id),
          patch: {
            status: 'sent',
            sent_at: nowIso,
            next_attempt_at: null,
            error: null,
            provider_message_id: String(answer.message_id ?? ''),
            ...(redacted ?? {}),
          },
          expected_version: Number(claimed.version),
        });
        processed += 1;
        continue;
      }

      if (status === 'failed') {
        await failedAttempt(ctx, claimed, now, 'delivery_failed');
        processed += 1;
        continue;
      }

      await failedAttempt(ctx, claimed, now, 'unavailable');
      processed += 1;
    } catch (error) {
      const code = errorCode(error);
      if (code === 'bad_input') {
        await ctx.sdk.data.update({
          table: 'notification_outbox',
          id: String(claimed.id),
          patch: { status: 'failed', next_attempt_at: null, error: 'bad_input' },
          expected_version: Number(claimed.version),
        });
        processed += 1;
        continue;
      }
      if (code === 'not_found' || code === 'not_configured') {
        await ctx.sdk.data.update({
          table: 'notification_outbox',
          id: String(claimed.id),
          patch: {
            status: 'pending',
            attempt: Number(claimed.attempt) - 1,
            next_attempt_at: new Date(now.getTime() + NO_PROVIDER_DELAY_SECONDS * 1000).toISOString(),
            error: code,
          },
          expected_version: Number(claimed.version),
        });
        processed += 1;
        continue;
      }
      await failedAttempt(ctx, claimed, now, code);
      processed += 1;
    }
  }
  return { processed };
}

export async function pruneOutboxJob(_input: unknown, ctx: PluginContext): Promise<Plain> {
  const nowIso = new Date().toISOString();
  let deleted = 0;
  let cursor: string | null = null;
  for (let pageNum = 0; pageNum < 5; pageNum += 1) {
    const page = await ctx.sdk.data.list({
      table: 'notification_outbox',
      where: { prune_after: { lte: nowIso } },
      order_by: { column: 'prune_after', direction: 'asc' },
      limit: 200,
      ...(cursor !== null ? { cursor } : {}),
    });
    for (const item of page.items) {
      const row = item as Row;
      const status = String(row.status);
      const keepLive = (status === 'pending' || status === 'sending') && row.body_null !== true;
      if (keepLive) continue;
      await ctx.sdk.data.delete({ table: 'notification_outbox', id: String(row.id) });
      deleted += 1;
    }
    cursor = page.next_cursor ?? null;
    if (cursor === null) break;
  }
  return { deleted };
}
