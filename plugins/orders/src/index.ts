import type { Plain, PluginContext, PluginModule } from '#sdk';
import { asRecord, fail, headersOf, onlyKeys, runCheckout, textOf } from './checkout.ts';
import { convertDraft, createDraft, defaultConvertSteps, deleteDraft } from './draft.ts';
import { purgeTestOrders } from './numbering.ts';
import { captureOnFulfillment, captureOrder, paymentEvent, refundOrder } from './payments.ts';
import { actorOf, type OrdersSdk, parseTransitionBody, STATE_COLUMN, transitionOrder } from './transitions.ts';

export { runCheckout, setKillAfter } from './checkout.ts';
export { convertDraft, createDraft, defaultConvertSteps, deleteDraft } from './draft.ts';
export {
  allocateOrderNumber,
  pickMode,
  purgeTestOrders,
  readMode,
  seriesFor,
} from './numbering.ts';
export {
  captureAfterPlacement,
  captureOnFulfillment,
  captureOrder,
  extendPendingHold,
  paymentEvent,
  placementPlan,
  refundOrder,
  sessionInput,
} from './payments.ts';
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
    const sdk = ctx.sdk as unknown as OrdersSdk;
    const before = await sdk.data.get({ table: 'orders', id: orderId });
    const from = String(before[STATE_COLUMN[parsed.dimension]]);
    const order = await transitionOrder(sdk, {
      orderId,
      dimension: parsed.dimension,
      to: parsed.to,
      reason: parsed.reason,
      actor,
    });
    // Capture-on-fulfillment runs after the transition commits; a capture error must not roll it back.
    try {
      await captureOnFulfillment(sdk, {
        orderId,
        dimension: parsed.dimension,
        from,
        to: parsed.to,
      });
    } catch {
      // Transition already committed.
    }
    const fresh = await sdk.data.get({ table: 'orders', id: orderId });
    return { status: 200, body: { order: (fresh ?? order) as unknown as Plain } };
  },

  async capture(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    const body = asRecord(request?.body) ?? {};
    onlyKeys(body, ['amount'], 'body');
    const headers = headersOf(request);
    const opKey = headers['idempotency-key'];
    if (!opKey) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
    const amount = body.amount === undefined ? undefined : textOf(body.amount, 'amount');
    const result = await captureOrder(ctx.sdk as unknown as OrdersSdk, {
      orderId,
      amount,
      opKey,
      actor: actorOf(request as Record<string, unknown>),
    });
    const order = await ctx.sdk.data.get({ table: 'orders', id: orderId });
    return { status: 200, body: { order: order as unknown as Plain, capture: result as unknown as Plain } };
  },

  async refund(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    const body = asRecord(request?.body) ?? {};
    onlyKeys(body, ['amount'], 'body');
    const headers = headersOf(request);
    const refundKey = headers['idempotency-key'];
    if (!refundKey) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
    const amount = textOf(body.amount, 'amount');
    const result = await refundOrder(ctx.sdk as unknown as OrdersSdk, {
      orderId,
      amount,
      refundKey,
      actor: actorOf(request as Record<string, unknown>),
    });
    const order = await ctx.sdk.data.get({ table: 'orders', id: orderId });
    return { status: 200, body: { order: order as unknown as Plain, refund: result as unknown as Plain } };
  },

  /** Host service only — no route. Resolves a pending authorization from the provider. */
  async paymentEvent(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return (await paymentEvent(ctx.sdk as unknown as OrdersSdk, input)) as unknown as Plain;
  },

  async purgeTest(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body) ?? {};
    onlyKeys(body, ['confirm'], 'body');
    const headers = headersOf(request);
    if (!headers['idempotency-key']) {
      throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
    }
    const counts = await purgeTestOrders(ctx.sdk as unknown as OrdersSdk, {
      confirm: body.confirm,
      actor: actorOf(request as Record<string, unknown>),
    });
    return { status: 200, body: counts as unknown as Plain };
  },

  async createDraftRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['cart_id'], 'body');
    const cartId = textOf(body.cart_id, 'cart_id');
    const headers = headersOf(request);
    const key = headers['idempotency-key'];
    if (!key) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
    const order = await createDraft(ctx.sdk as unknown as OrdersSdk, {
      cartId,
      key,
      actor: actorOf(request as Record<string, unknown>),
    });
    return { status: 201, body: order as unknown as Plain };
  },

  async convertDraftRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    const body = asRecord(request?.body);
    if (body === null) throw fail('bad_input', 'a JSON object body is required');
    onlyKeys(body, ['payment'], 'body');
    const payment = asRecord(body.payment);
    if (payment === null) throw fail('bad_input', 'payment must be an object');
    onlyKeys(payment, ['provider', 'token'], 'payment');
    const headers = headersOf(request);
    const key = headers['idempotency-key'];
    if (!key) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
    const sdk = ctx.sdk as unknown as OrdersSdk;
    const result = await convertDraft(sdk, defaultConvertSteps(sdk), {
      orderId,
      key,
      payment: {
        provider: textOf(payment.provider, 'payment.provider'),
        token: textOf(payment.token, 'payment.token'),
      },
      actor: actorOf(request as Record<string, unknown>),
    });
    return { status: 200, body: { order: result.order as unknown as Plain, replayed: result.replayed } };
  },

  async deleteDraftRoute(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    await deleteDraft(ctx.sdk as unknown as OrdersSdk, { id: orderId });
    return { status: 200, body: { deleted: true } };
  },
};
