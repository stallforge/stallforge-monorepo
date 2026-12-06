import type { Plain, PluginContext, PluginModule } from '#sdk';
import { asRecord, fail, headersOf, onlyKeys, runCheckout, textOf } from './checkout.ts';
import { actorOf, type OrdersSdk, parseTransitionBody, transitionOrder } from './transitions.ts';

export { runCheckout, setKillAfter } from './checkout.ts';
export {
  applyOrderChange,
  ensureInitialChange,
  initialChange,
  placementStates,
  transitionOrder,
} from './transitions.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async checkout(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['cart_id', 'payment'], 'body');
    const cartId = textOf(body.cart_id, 'cart_id');
    const payment = asRecord(body.payment);
    if (payment === null) throw fail('bad_input', 'payment must be an object');
    onlyKeys(payment, ['provider', 'token'], 'payment');
    const provider = textOf(payment.provider, 'payment.provider');
    const token = textOf(payment.token, 'payment.token');

    const headers = headersOf(request);
    const attemptId = headers['idempotency-key'];
    if (!attemptId) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');

    return runCheckout(ctx, {
      attempt_id: attemptId,
      cart_id: cartId,
      payment: { provider, token },
    });
  },

  async getOrder(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    let order: Record<string, Plain>;
    try {
      order = (await ctx.sdk.data.get({ table: 'orders', id: orderId })) as Record<string, Plain>;
    } catch (error) {
      if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `order ${orderId} was not found`);
      throw error;
    }
    const lines = await ctx.sdk.data.list({ table: 'order_lines', where: { order_id: orderId }, limit: 200 });
    return { status: 200, body: { ...order, lines: lines.items as Plain[] } };
  },

  async transition(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    const parsed = parseTransitionBody(request?.body);
    const actor = actorOf(request as Record<string, unknown>);
    const order = await transitionOrder(ctx.sdk as unknown as OrdersSdk, {
      orderId,
      dimension: parsed.dimension,
      to: parsed.to,
      reason: parsed.reason,
      actor,
    });
    return { status: 200, body: { order: order as unknown as Plain } };
  },
};
