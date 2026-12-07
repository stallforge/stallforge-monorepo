import type { Plain, PluginContext, PluginModule } from '#sdk';
import { deliverDue, fanOut, handlerName, purgeDeliveries, SUBSCRIBED_EVENTS } from './pipeline.ts';
import {
  createEndpoint,
  deleteEndpoint,
  enableEndpoint,
  listDeliveries,
  listEndpoints,
  replayDelivery,
  updateEndpoint,
} from './routes.ts';

function asRecord(input: Plain): Record<string, Plain> {
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    return input as Record<string, Plain>;
  }
  return {};
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    for (const event of SUBSCRIBED_EVENTS) {
      await ctx.sdk.events.on(event, handlerName(event));
    }
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async onEvent_order_placed(payload: Plain, ctx: PluginContext): Promise<Plain> {
    return fanOut(ctx.sdk, 'order.placed', asRecord(payload));
  },
  async onEvent_payment_refunded(payload: Plain, ctx: PluginContext): Promise<Plain> {
    return fanOut(ctx.sdk, 'payment.refunded', asRecord(payload));
  },
  async onEvent_payment_dispute_opened(payload: Plain, ctx: PluginContext): Promise<Plain> {
    return fanOut(ctx.sdk, 'payment.dispute_opened', asRecord(payload));
  },
  async deliverJob(_input: Plain, ctx: PluginContext): Promise<Plain> {
    return deliverDue(ctx.sdk);
  },
  async purgeJob(_input: Plain, ctx: PluginContext): Promise<Plain> {
    return purgeDeliveries(ctx.sdk);
  },
  createEndpoint,
  listEndpoints,
  updateEndpoint,
  deleteEndpoint,
  enableEndpoint,
  listDeliveries,
  replayDelivery,
};
