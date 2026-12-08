import type { PluginContext, PluginModule } from '#sdk';
import { register, signIn } from './auth.ts';
import {
  addGroupMember,
  createGroup,
  deleteGroup,
  getGroup,
  listGroupMembers,
  listGroups,
  removeGroupMember,
  updateGroup,
} from './groups.ts';
import { exportMyData, onErasureRequested, requestDeletion } from './privacy.ts';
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
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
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
  requestDeletion,
  exportMyData,
  onErasureRequested,
  listGroups,
  createGroup,
  getGroup,
  updateGroup,
  deleteGroup,
  listGroupMembers,
  addGroupMember,
  removeGroupMember,
  pruneTokensJob,
  pruneTokensService,
};
