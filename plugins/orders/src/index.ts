import type { Plain, PluginContext, PluginModule } from '#sdk';
import {
  asRecord,
  fail,
  handleCheckout,
  handleComplete,
  handleStart,
  headersOf,
  onlyKeys,
  publicCheckoutBody,
  sdkOf,
  textOf,
} from './checkout.ts';
import { readPolicy } from './consent.ts';
import { convertDraft, createDraft, defaultConvertSteps, deleteDraft } from './draft.ts';
import { summarize } from './ledger.ts';
import { lookupOrder } from './lookup.ts';
import { purgeTestOrders } from './numbering.ts';
import { captureOrder, paymentEvent, refundOrder, tenderFor } from './payments.ts';
import { backfillEmailNormalized, onErasureRequested } from './privacy.ts';
import { onProviderEvent } from './provider-events.ts';
import { reconcileCheckouts } from './reconcile.ts';
import {
  applyDimensionTransition,
  cancelOrder,
  claimGuestOrders,
  getOrderDocumentView,
  getOrderForCustomer,
  getOrderForStaff,
  getOrderNotificationView,
  listByCustomer,
  listByEmailHash,
  listOrderChanges,
  refundOrderService,
  setFulfillmentState,
  setReturnState,
  updateOrderContact,
} from './services.ts';
import { actorOf, listAll, type OrdersSdk, parseTransitionBody } from './transitions.ts';
import type { CheckoutSdk } from './types.ts';

export { completeAttempt, holdOf, loadAttempt, markFailed, releaseHold, startAttempt } from './attempt.ts';
export {
  handleCheckout,
  handleComplete,
  handleStart,
  publicCheckoutBody,
  runCheckout,
  setKillAfter,
} from './checkout.ts';
export { convertDraft, createDraft, defaultConvertSteps, deleteDraft } from './draft.ts';
export { checkOperation, holdsInvariant, planCapture, planRefund, summarize, totalsOf } from './ledger.ts';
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
export { type ReconcilePorts, type ReconcileSummary, reconcileCheckouts, reconcilePorts } from './reconcile.ts';
export { authorizeTenders, parseTenderRequests, splitTenders, tenderKey, voidTenders } from './tenders.ts';
export {
  applyOrderChange,
  ensureInitialChange,
  initialChange,
  placementStates,
  transitionOrder,
} from './transitions.ts';

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(ctx: PluginContext) {
    await ctx.sdk.events.on('payment.status_changed', 'onPaymentStatusChanged');
    await ctx.sdk.events.on('privacy.erasure_requested', 'onErasureRequested');
  },
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async checkout(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return handleCheckout(request, ctx);
  },

  async storeCheckout(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return publicCheckoutBody(await handleCheckout(request, ctx, { consent: true }));
  },

  async checkoutStart(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return handleStart(request, ctx);
  },

  async checkoutComplete(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return handleComplete(request, ctx);
  },

  async checkoutPolicy(_request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return { status: 200, body: await readPolicy(sdkOf(ctx)) };
  },

  async storeLookup(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return lookupOrder(request, ctx);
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
    const { order } = await applyDimensionTransition(sdk, {
      orderId,
      dimension: parsed.dimension,
      to: parsed.to,
      reason: parsed.reason,
      actor,
    });
    return { status: 200, body: { order: order as unknown as Plain } };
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
    onlyKeys(body, ['amount', 'payment_id'], 'body');
    const headers = headersOf(request);
    const refundKey = headers['idempotency-key'];
    if (!refundKey) throw fail('idempotency_key_missing', 'This route needs an Idempotency-Key header.');
    const amount = textOf(body.amount, 'amount');
    const sdk = ctx.sdk as unknown as OrdersSdk;
    const tender =
      body.payment_id === undefined ? undefined : await tenderFor(sdk, orderId, textOf(body.payment_id, 'payment_id'));
    const result = await refundOrder(sdk, {
      orderId,
      amount,
      refundKey,
      ...(tender === undefined ? {} : { tender }),
      actor: actorOf(request as Record<string, unknown>),
    });
    const order = await ctx.sdk.data.get({ table: 'orders', id: orderId });
    return { status: 200, body: { order: order as unknown as Plain, refund: result as unknown as Plain } };
  },

  async listPayments(request: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const params = asRecord(request?.params) ?? {};
    const orderId = textOf(params.id, 'id');
    const sdk = ctx.sdk as unknown as OrdersSdk;
    try {
      await sdk.data.get({ table: 'orders', id: orderId });
    } catch (error) {
      if ((error as { code?: string })?.code === 'not_found') throw fail('not_found', `order ${orderId} was not found`);
      throw error;
    }
    const rows = await listAll(sdk, { table: 'payments', where: { order_id: orderId } });
    return { status: 200, body: { items: rows as unknown as Plain, summary: summarize(rows) as unknown as Plain } };
  },

  /** Host service only — no route. Resolves a pending authorization from the provider. */
  async paymentEvent(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return (await paymentEvent(ctx.sdk as unknown as OrdersSdk, input)) as unknown as Plain;
  },

  /** Job `reconcile-checkouts`; the host passes no input and the wall clock is used. */
  async reconcileCheckoutsJob(_input: Record<string, Plain> | null, ctx: PluginContext): Promise<Plain> {
    return (await reconcileCheckouts(ctx.sdk as unknown as CheckoutSdk, null)) as unknown as Plain;
  },

  /** Service `reconcile_checkouts`: one pass on demand, with an optional ISO `now` so a caller can move time. */
  async reconcileCheckouts(input: Record<string, Plain> | null, ctx: PluginContext): Promise<Plain> {
    return (await reconcileCheckouts(ctx.sdk as unknown as CheckoutSdk, input ?? {})) as unknown as Plain;
  },

  /** Subscriber for `payment.status_changed`; no route. */
  async onPaymentStatusChanged(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return onProviderEvent(ctx.sdk as unknown as CheckoutSdk, input ?? {});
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

  async getOrderForCustomerService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return getOrderForCustomer(ctx.sdk as unknown as OrdersSdk, input);
  },

  async listByCustomerService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return listByCustomer(ctx.sdk as unknown as OrdersSdk, input);
  },
  async listByEmailHashService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return listByEmailHash(ctx.sdk as unknown as OrdersSdk, input);
  },

  async claimGuestOrdersService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return claimGuestOrders(ctx.sdk as unknown as OrdersSdk, input);
  },

  async updateOrderContactService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return updateOrderContact(ctx.sdk as unknown as OrdersSdk, input);
  },

  async refundOrderService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return refundOrderService(ctx.sdk as unknown as OrdersSdk, input);
  },

  async cancelOrderService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return cancelOrder(ctx.sdk as unknown as OrdersSdk, input);
  },

  async getOrderForStaffService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return getOrderForStaff(ctx.sdk as unknown as OrdersSdk, input);
  },

  async listOrderChangesService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return listOrderChanges(ctx.sdk as unknown as OrdersSdk, input);
  },

  async getOrderNotificationViewService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return getOrderNotificationView(ctx.sdk as unknown as OrdersSdk, input);
  },

  async setFulfillmentStateService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return setFulfillmentState(ctx.sdk as unknown as OrdersSdk, input);
  },

  async getOrderDocumentViewService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return getOrderDocumentView(ctx.sdk as unknown as OrdersSdk, input);
  },

  async setReturnStateService(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return setReturnState(ctx.sdk as unknown as OrdersSdk, input);
  },

  async onErasureRequested(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    return onErasureRequested(ctx.sdk as unknown as OrdersSdk, input ?? {});
  },

  async backfillEmailNormalizedJob(_input: Record<string, Plain> | null, ctx: PluginContext): Promise<Plain> {
    return backfillEmailNormalized(ctx.sdk as unknown as OrdersSdk);
  },
};
