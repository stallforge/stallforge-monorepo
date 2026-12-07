import type { PluginContext, PluginModule } from '#sdk';
import { addNote, cancelOrder, createRefund, listNotes, listRefunds, updateContact } from './actions.ts';
import { onErasureRequested } from './erasure.ts';
import { createFulfillment, listFulfillments } from './fulfillments.ts';
import { cancelFulfillment, markDelivered, markShipped } from './lifecycle.ts';
import { getTimeline } from './timeline.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  createFulfillment,
  listFulfillments,
  markShipped,
  markDelivered,
  cancelFulfillment,
  cancelOrder,
  createRefund,
  listRefunds,
  updateContact,
  addNote,
  listNotes,
  getTimeline,
  onErasureRequested,
};
