import type { Plain, PluginContext } from '#sdk';
import { nowIso } from './common.ts';

export type LedgerKind =
  | 'erasure_received'
  | 'erasure_blocked'
  | 'erasure_dispatched'
  | 'erasure_plugin_reported'
  | 'erasure_completed'
  | 'consent_granted'
  | 'consent_withdrawn'
  | 'policy_set'
  | 'hold_placed'
  | 'hold_released';

export type LedgerEntry = {
  kind: LedgerKind;
  customer_id?: string | null;
  request_id?: string | null;
  actor?: string | null;
  details?: Record<string, Plain>;
};

// Ids and codes only. Never an email address, a name or free text.
export async function appendLedger(ctx: PluginContext, entry: LedgerEntry): Promise<void> {
  await ctx.sdk.data.insert({
    table: 'privacy_ledger',
    row: {
      kind: entry.kind,
      customer_id: entry.customer_id ?? null,
      request_id: entry.request_id ?? null,
      actor: entry.actor ?? null,
      occurred_at: nowIso(),
      details: entry.details ?? {},
    },
  });
  const target = entry.request_id ?? entry.customer_id ?? null;
  await ctx.sdk.audit.record({
    action: `privacy.${entry.kind}`,
    ...(target !== null ? { target } : {}),
    details: { customer_id: entry.customer_id ?? null },
  });
}
