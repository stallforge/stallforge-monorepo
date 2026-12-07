import type { PluginContext, PluginModule } from '#sdk';
import { register, signIn } from './auth.ts';
import {
  pruneTokensJob,
  pruneTokensService,
  requestEmailVerification,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
} from './tokens.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  register,
  signIn,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
  requestEmailVerification,
  pruneTokensJob,
  pruneTokensService,
};
