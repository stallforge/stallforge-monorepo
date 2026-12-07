import type { PluginContext, PluginModule } from '#sdk';
import { deliverOutboxJob, pruneOutboxJob } from './delivery.ts';
import { onErasureRequested } from './erasure.ts';
import { getOutboxRow, listOutbox } from './outbox-view.ts';
import { onOrderPlaced, onOrderShipped, queueNotificationService } from './queue.ts';
import { redactOutboxJob } from './redact.ts';
import { deleteTemplate, getTemplate, listTemplates, previewTemplate, upsertTemplate } from './template-routes.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('order.placed', 'onOrderPlaced');
    await ctx.sdk.events.on('order.shipped', 'onOrderShipped');
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  onOrderPlaced,
  onOrderShipped,
  onErasureRequested,
  queueNotificationService,
  listOutbox,
  getOutboxRow,
  deliverOutboxJob,
  redactOutboxJob,
  pruneOutboxJob,
  listTemplates,
  getTemplate,
  upsertTemplate,
  deleteTemplate,
  previewTemplate,
};
