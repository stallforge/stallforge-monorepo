import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, type Row } from './common.ts';

const MAX_RETRIES = 3;
const EMAIL_HASH_RE = /^[a-f0-9]{64}$/;

async function eraseWhere(
  ctx: PluginContext,
  where: Record<string, string>,
  customerId: string,
  nowIso: string,
): Promise<void> {
  let cursor: string | null = null;
  for (;;) {
    const page = await ctx.sdk.data.list({
      table: 'notification_outbox',
      where,
      limit: 200,
      ...(cursor !== null ? { cursor } : {}),
    });
    for (const item of page.items) {
      const row = item as Row;
      if (row.erased_at !== null && row.erased_at !== undefined) continue;
      let current = row;
      let done = false;
      for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
        const status = String(current.status);
        const nextStatus = status === 'pending' || status === 'sending' ? 'canceled' : status;
        try {
          await ctx.sdk.data.update({
            table: 'notification_outbox',
            id: String(current.id),
            patch: {
              recipient_email: `anonymized-${customerId}@anonymized.invalid`,
              subject: null,
              body_html: null,
              body_text: null,
              redact_values: null,
              redact_after: null,
              next_attempt_at: null,
              recipient_hash: null,
              status: nextStatus,
              erased_at: nowIso,
            },
            expected_version: Number(current.version),
          });
          done = true;
          break;
        } catch (error) {
          const code = (error as { code?: string })?.code;
          if (code === 'version_conflict' || code === 'conflict') {
            current = (await ctx.sdk.data.get({
              table: 'notification_outbox',
              id: String(current.id),
            })) as Row;
            if (current.erased_at !== null && current.erased_at !== undefined) {
              done = true;
              break;
            }
            continue;
          }
          throw error;
        }
      }
      if (!done) throw fail('conflict', 'outbox row changed concurrently during erasure');
    }
    cursor = page.next_cursor ?? null;
    if (cursor === null) break;
  }
}

export async function onErasureRequested(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const obj = asRecord(input);
  if (obj === null) throw fail('bad_input', 'erasure payload must be an object');
  const requestId = obj.request_id;
  const customerId = obj.customer_id;
  if (typeof requestId !== 'string' || requestId === '') {
    throw fail('bad_input', 'request_id is required');
  }
  if (typeof customerId !== 'string' || customerId === '') {
    throw fail('bad_input', 'customer_id is required');
  }

  let emailHash: string | undefined;
  if (obj.email_hash !== undefined && obj.email_hash !== null) {
    if (typeof obj.email_hash !== 'string' || !EMAIL_HASH_RE.test(obj.email_hash)) {
      throw fail('bad_input', 'email_hash must be 64 lowercase hex characters');
    }
    emailHash = obj.email_hash;
  }

  const nowIso = new Date().toISOString();
  await eraseWhere(ctx, { customer_id: customerId }, customerId, nowIso);
  if (emailHash !== undefined) {
    await eraseWhere(ctx, { recipient_hash: emailHash }, customerId, nowIso);
  }

  await ctx.sdk.events.emit('privacy.erasure_completed', {
    request_id: requestId,
    plugin: 'notification-templates',
  });
  return { completed: true };
}
