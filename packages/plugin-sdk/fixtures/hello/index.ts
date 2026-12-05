// A plugin written in TypeScript with erasable syntax only, so Node runs it by type stripping.
// An author imports these types from the sdk package; this repository reaches them through an alias.
import type { Handlers, PluginContext, PluginModule } from '#sdk-types';

export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('ping', 'onPing');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers: Handlers = {
  async onPing(input, ctx) {
    await ctx.sdk.events.emit('pong', { n: input.n ?? null });
    return null;
  },
};
