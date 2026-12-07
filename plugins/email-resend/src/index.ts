import type { PluginContext, PluginModule } from '#sdk';
import { fail, sendMessage } from './send.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async describe(_input: Record<string, unknown>, _ctx: PluginContext) {
    return { channels: ['email'] };
  },

  async send(input: Record<string, unknown>, ctx: PluginContext) {
    return sendMessage(ctx, input);
  },

  async getStatus(_input: Record<string, unknown>, _ctx: PluginContext) {
    throw fail('not_found', 'message was not found');
  },
};
