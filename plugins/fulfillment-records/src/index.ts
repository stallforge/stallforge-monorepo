import type { PluginContext, PluginModule } from '#sdk';
import { createFulfillment, listFulfillments } from './fulfillments.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  createFulfillment,
  listFulfillments,
};
