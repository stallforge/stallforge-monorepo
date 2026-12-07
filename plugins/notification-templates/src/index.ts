import type { PluginContext, PluginModule } from '#sdk';
import { getOutboxRow, listOutbox } from './outbox-view.ts';
import { onOrderPlaced, onOrderShipped, queueNotificationService } from './queue.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('order.placed', 'onOrderPlaced');
    await ctx.sdk.events.on('order.shipped', 'onOrderShipped');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  onOrderPlaced,
  onOrderShipped,
  queueNotificationService,
  listOutbox,
  getOutboxRow,
};
