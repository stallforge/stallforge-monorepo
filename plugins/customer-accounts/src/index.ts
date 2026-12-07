import type { PluginContext, PluginModule } from '#sdk';
import { register, signIn } from './auth.ts';
import {
  claimGuestOrders,
  createAddress,
  deleteAddress,
  getMe,
  getMyOrder,
  getMyOrders,
  listAddresses,
  signOut,
  updateAddress,
  updateMe,
} from './profile.ts';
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
  signOut,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
  requestEmailVerification,
  getMe,
  updateMe,
  listAddresses,
  createAddress,
  updateAddress,
  deleteAddress,
  getMyOrders,
  getMyOrder,
  claimGuestOrders,
  pruneTokensJob,
  pruneTokensService,
};
