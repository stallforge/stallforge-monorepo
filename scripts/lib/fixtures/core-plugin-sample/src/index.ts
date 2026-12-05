import type { Handlers, PluginModule } from '@stallforge/plugin-sdk';

export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers: Handlers = {
  async ping() {
    return { ok: true };
  },
};
