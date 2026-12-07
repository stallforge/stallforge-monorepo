import type { Plain, PluginContext } from '#sdk';
import { asRecord, fail, isCode, listAll, type Row, textOf } from './common.ts';

export const PLUGIN_NAME = 'invoicing';

const MAX_RETRIES = 3;

function countryOf(shipTo: unknown): string | null {
  const record = asRecord(shipTo);
  if (record === null) return null;
  return typeof record.country === 'string' ? record.country : null;
}

export async function redactDocumentsFor(
  ctx: PluginContext,
  input: { customerId: string; emailHash: string | null },
): Promise<{ redacted: number; retained: boolean }> {
  if ((await ctx.sdk.settings.get('retain_on_erasure')) === true) {
    await ctx.sdk.audit.record({
      action: 'erasure_retained',
      target: input.customerId,
      details: { retained: true },
    });
    return { redacted: 0, retained: true };
  }

  const byCustomer = await listAll(ctx.sdk, 'documents', { customer_id: input.customerId });
  const byHash = input.emailHash !== null ? await listAll(ctx.sdk, 'documents', { buyer_hash: input.emailHash }) : [];
  const seen = new Set<string>();
  const targets: Row[] = [];
  for (const row of [...byCustomer, ...byHash]) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    targets.push(row);
  }

  let redacted = 0;
  for (const target of targets) {
    if (target.anonymized === true) continue;
    let row = target;
    let done = false;
    for (let attempt = 0; attempt < MAX_RETRIES; attempt += 1) {
      if (row.anonymized === true) {
        done = true;
        break;
      }
      const country = countryOf(row.ship_to);
      try {
        await ctx.sdk.data.update({
          table: 'documents',
          id: row.id,
          expected_version: row.version,
          patch: {
            email: null,
            billing_address: null,
            buyer_hash: null,
            ship_to: { country },
            anonymized: true,
          },
        });
        redacted += 1;
        done = true;
        break;
      } catch (error) {
        if (!isCode(error, 'version_conflict')) throw error;
        row = (await ctx.sdk.data.get({ table: 'documents', id: row.id })) as Row;
      }
    }
    if (!done) {
      throw fail('conflict', `document ${target.id} changed concurrently during erasure`);
    }
  }
  return { redacted, retained: false };
}

export async function onErasureRequested(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
  const requestId = textOf(input?.request_id, 'request_id', 200);
  const customerId = textOf(input?.customer_id, 'customer_id', 200);
  const emailHash =
    typeof input?.email_hash === 'string' && /^[0-9a-f]{64}$/.test(input.email_hash) ? input.email_hash : null;
  const result = await redactDocumentsFor(ctx, { customerId, emailHash });
  await ctx.sdk.events.emit('privacy.erasure_completed', {
    request_id: requestId,
    plugin: PLUGIN_NAME,
  });
  return { completed: true, ...result };
}
