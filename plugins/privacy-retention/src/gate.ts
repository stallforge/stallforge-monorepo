import type { PluginContext } from '#sdk';

export type GateResult = { ok: true } | { ok: false; reason: 'legal_hold' | 'retention_keep_forever' };

export async function checkGate(ctx: PluginContext, customerId: string): Promise<GateResult> {
  const holds = await ctx.sdk.data.list({
    table: 'legal_holds',
    where: { customer_id: customerId, active: true },
    limit: 1,
  });
  if (holds.items.length > 0) return { ok: false, reason: 'legal_hold' };
  const policy = await ctx.sdk.data.list({
    table: 'retention_policies',
    where: { data_class: 'customers' },
    limit: 1,
  });
  if (policy.items.length > 0 && policy.items[0]?.action === 'keep') {
    return { ok: false, reason: 'retention_keep_forever' };
  }
  return { ok: true };
}
