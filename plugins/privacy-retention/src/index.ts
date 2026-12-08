import type { PluginContext, PluginModule } from '#sdk';
import { listConsents, recordConsent } from './consent.ts';
import {
  getErasureRequest,
  listErasureRequests,
  onDeletionRequested,
  onErasureCompleted,
  onHousekeepingRun,
  reconcileErasureJob,
  requestErasure,
  retryErasure,
} from './erasure.ts';
import { exportCustomerRecords } from './export.ts';
import { listLegalHolds, placeLegalHold, releaseLegalHold } from './holds.ts';
import { listLedger } from './ledger.ts';
import { getRetentionPolicyService, listRetentionPolicies, upsertRetentionPolicy } from './policies.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('customer.deletion_requested', 'onDeletionRequested');
    await ctx.sdk.events.on('privacy.erasure_completed', 'onErasureCompleted');
    await ctx.sdk.events.on('housekeeping.run', 'onHousekeepingRun');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  onDeletionRequested,
  onErasureCompleted,
  onHousekeepingRun,
  reconcileErasureJob,
  requestErasure,
  listErasureRequests,
  getErasureRequest,
  retryErasure,
  listRetentionPolicies,
  upsertRetentionPolicy,
  getRetentionPolicyService,
  placeLegalHold,
  listLegalHolds,
  releaseLegalHold,
  recordConsent,
  listConsents,
  listLedger,
  exportCustomerRecords,
};
