import type { Handlers, PluginContext, PluginModule } from '__SDK_PACKAGE__';

export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers: Handlers = {
  async hello(request, ctx) {
    const asked = request?.query?.name;
    const who = typeof asked === 'string' && asked !== '' ? asked : 'world';
    await ctx.sdk.events.emit('example.greeted', { who });
    return { status: 200, body: { greeting: `Hello, ${who}.` } };
  },
};
