import type { Plain, PluginModule } from '#sdk';

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

const notYet = async (): Promise<Plain> => {
  throw fail('not_configured', 'the Razorpay handlers are not implemented yet');
};

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  createSession: notYet,
  authorize: notYet,
  completeAction: notYet,
  capture: notYet,
  voidPayment: notYet,
  refund: notYet,
  getStatus: notYet,
  handleWebhook: notYet,
};
