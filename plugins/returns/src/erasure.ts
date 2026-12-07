import type { PluginContext } from '#sdk';
import { fail, isCode, listAll, type Row, textOf } from './common.ts';

export const PLUGIN_NAME = 'returns';
const HASH = /^[0-9a-f]{64}$/;
const ATTEMPTS = 3;

type ReturnRow = Row & { anonymized?: boolean | null };

async function collect(ctx: PluginContext, customerId: string, emailHash: string | null): Promise<ReturnRow[]> {
  const byId = new Map<string, ReturnRow>();
  const own =
    customerId === '' ? [] : ((await listAll(ctx.sdk, 'returns', { customer_id: customerId })) as ReturnRow[]);
  for (const row of own) byId.set(row.id, row);
  if (emailHash !== null) {
    const guest = (await listAll(ctx.sdk, 'returns', { buyer_hash: emailHash })) as ReturnRow[];
    for (const row of guest) byId.set(row.id, row);
  }
  return [...byId.values()];
}

/** Clears free text and the guest hash on the matching returns. Ids, lines, quantities and amounts stay. */
export async function clearReturnNotes(
  ctx: PluginContext,
  input: { customerId: string; emailHash: string | null },
): Promise<number> {
  let cleared = 0;
  for (const first of await collect(ctx, input.customerId, input.emailHash)) {
    let row: ReturnRow | undefined = first;
    for (let attempt = 1; row !== undefined && row.anonymized !== true; attempt += 1) {
      try {
        await ctx.sdk.data.update({
          table: 'returns',
          id: row.id,
          patch: { note: null, staff_note: null, buyer_hash: null, anonymized: true },
          expected_version: row.version,
        });
        cleared += 1;
        row = undefined;
      } catch (error) {
        if (!isCode(error, 'precondition_failed', 'version_conflict')) throw error;
        if (attempt >= ATTEMPTS) {
          throw fail('conflict', `return ${first.id} kept changing during erasure`, {
            reason: 'erasure_contended',
          });
        }
        const fresh = await ctx.sdk.data.get({ table: 'returns', id: first.id });
        row = fresh === null ? undefined : (fresh as ReturnRow);
      }
    }
  }
  return cleared;
}

export async function onErasureRequested(input: unknown, ctx: PluginContext): Promise<{ completed: true }> {
  const body = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const requestId = textOf(body.request_id, 'request_id');
  const customerId = typeof body.customer_id === 'string' ? body.customer_id : '';
  const emailHash = typeof body.email_hash === 'string' && HASH.test(body.email_hash) ? body.email_hash : null;
  await clearReturnNotes(ctx, { customerId, emailHash });
  await ctx.sdk.events.emit('privacy.erasure_completed', { request_id: requestId, plugin: PLUGIN_NAME });
  return { completed: true };
}
