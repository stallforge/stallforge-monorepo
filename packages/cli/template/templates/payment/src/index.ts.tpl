// A fake payment provider plugin. It stores sessions in its own table and shows the patterns the payment
// contract asks for: the signature checked with hmac, a duplicate event removed by one batch, status events.
// It implements the payment contract, not the provider's own vocabulary. How the fake provider's behaviour maps:
//   token tok_ok       -> automatic capture gives status captured with the whole amount in captured (provider
//                         succeeded); manual capture gives authorized (provider requires_capture)
//   token tok_decline  -> a declined result with code card_declined (the provider answers 402 card_declined; a
//                         decline is a result here, not an error)
//   token tok_3ds      -> status requires_action and redirect_url set to the relative path
//                         /fake-payment/return/<session_id>; completeAction settles it like tok_ok and is refused
//                         in any other status
//   token pending      -> status pending (asynchronous acceptance; neither authorized nor captured)
//   provider_payload   -> same settlement as tok_ok when the map is present
//   order_id no-void   -> voidPayment answers not_supported
//   a new session      -> created (provider requires_confirmation) plus a public client map
//   refund over the captured amount, or on a session that is not captured -> the error code refund_rejected
//                         (provider 422 refund_exceeds_captured)
//   a webhook event    -> carries the contract status directly; a captured event also sets captured
const STATUSES = [
  'created',
  'requires_action',
  'pending',
  'authorized',
  'captured',
  'declined',
  'canceled',
  'refunded',
];
const MINOR = /^(0|[1-9][0-9]{0,18})$/;
const fail = (code, message) => Object.assign(new Error(message), { code });
const minor = (value, label) => {
  if (typeof value !== 'string' || !MINOR.test(value))
    throw fail('bad_input', `${label} must be a string of minor units`);
  return BigInt(value);
};

async function load(ctx, sessionId) {
  const page = await ctx.sdk.data.list({ table: 'sessions', where: { session_id: String(sessionId) }, limit: 1 });
  if (page.items.length === 0) throw fail('not_found', `session ${sessionId} was not found`);
  return page.items[0];
}

async function setStatus(ctx, row, patch) {
  const next = await ctx.sdk.data.update({ table: 'sessions', id: row.id, patch, expected_version: row.version });
  await ctx.sdk.events.emit('payment.status_changed', { session_id: next.session_id, status: next.status });
  return next;
}

// A token that works: automatic capture captures the whole amount, manual capture only authorizes.
async function settle(ctx, row) {
  const patch =
    row.capture_method === 'manual' ? { status: 'authorized' } : { status: 'captured', captured: row.amount };
  const next = await setStatus(ctx, row, patch);
  return { status: next.status, code: null, redirect_url: null };
}

// The row patch for a provider event. A captured event also sets the captured amount (the event may carry a
// smaller one as a string of minor units, never more than the amount), so a later refund is checked against it.
function patchFor(row, event) {
  if (event.status !== 'captured') return { status: event.status };
  const captured = event.captured === undefined ? row.amount : event.captured;
  if (minor(captured, 'captured') > minor(row.amount, 'amount'))
    throw fail('bad_input', 'captured is more than the amount');
  return { status: 'captured', captured };
}

async function refundedSoFar(ctx, sessionId) {
  let total = 0n;
  let cursor = null;
  do {
    const page = await ctx.sdk.data.list({ table: 'refunds', where: { session_id: sessionId }, limit: 200, cursor });
    for (const item of page.items) total += BigInt(String(item.amount));
    cursor = page.next_cursor;
  } while (cursor);
  return total;
}

export default {
  async activate() {},
  async dispose() {},
};

export const handlers = {
  async createSession(input, ctx) {
    minor(input.amount, 'amount');
    if (input.test_mode === true) {
      // Sandbox credentials are always available for this fixture.
    }
    const suffix = (await ctx.sdk.crypto.random_bytes({ length: 9 })).replace(/[^A-Za-z0-9]/g, 'x');
    const orderId = String(input.order_id);
    const currency = String(input.currency);
    const captureMethod = input.capture_method === 'manual' ? 'manual' : 'automatic';
    const made = await ctx.sdk.data.insert_if_absent({
      table: 'sessions',
      key: ['order_id'],
      row: {
        session_id: `ps_${suffix}`,
        order_id: orderId,
        status: 'created',
        amount: input.amount,
        currency,
        capture_method: captureMethod,
        captured: '0',
      },
    });
    const row = made.row;
    if (row.amount !== input.amount || row.currency !== currency) {
      throw fail('conflict', 'this order already has a payment session with different details');
    }
    if (made.inserted) {
      await ctx.sdk.events.emit('payment.status_changed', { session_id: row.session_id, status: 'created' });
    }
    return {
      session_id: row.session_id,
      status: row.status,
      client: { order_id: `prov_${orderId}`, key_id: 'pk_test' },
    };
  },
  async authorize(input, ctx) {
    const row = await load(ctx, input.session_id);
    const hasToken = typeof input.token === 'string' && input.token.length > 0;
    const hasPayload = input.provider_payload !== undefined && input.provider_payload !== null;
    if (!hasToken && !hasPayload) throw fail('bad_input', 'authorize needs token or provider_payload');
    if (hasPayload) return settle(ctx, row);
    if (input.token === 'pending') {
      await setStatus(ctx, row, { status: 'pending' });
      return { status: 'pending', code: null, redirect_url: null };
    }
    if (input.token === 'tok_3ds') {
      await setStatus(ctx, row, { status: 'requires_action' });
      return { status: 'requires_action', code: null, redirect_url: `/fake-payment/return/${row.session_id}` };
    }
    if (input.token !== 'tok_ok') {
      await setStatus(ctx, row, { status: 'declined' });
      return { status: 'declined', code: 'card_declined', redirect_url: null };
    }
    return settle(ctx, row);
  },
  async completeAction(input, ctx) {
    const row = await load(ctx, input.session_id);
    if (row.status !== 'requires_action') throw fail('bad_input', 'the session is not waiting for an action');
    const settled = await settle(ctx, row);
    return { status: settled.status };
  },
  async capture(input, ctx) {
    const row = await load(ctx, input.session_id);
    if (row.status !== 'authorized') throw fail('bad_input', 'only an authorized session can be captured');
    const amount = input.amount === undefined ? row.amount : input.amount;
    if (minor(amount, 'amount') > minor(row.amount, 'amount'))
      throw fail('bad_input', 'capture is more than the authorized amount');
    const next = await setStatus(ctx, row, { status: 'captured', captured: amount });
    return { status: next.status, captured: next.captured };
  },
  async voidPayment(input, ctx) {
    const row = await load(ctx, input.session_id);
    if (row.order_id === 'no-void') throw fail('not_supported', 'this provider cannot void a payment');
    const next = await setStatus(ctx, row, { status: 'canceled' });
    return { status: next.status };
  },
  async refund(input, ctx) {
    const row = await load(ctx, input.session_id);
    const amount = String(input.amount);
    const refundKey = String(input.refund_key);
    if (refundKey === '') throw fail('bad_input', 'refund needs a refund_key');
    const prior = await ctx.sdk.data.list({ table: 'refunds', where: { refund_key: refundKey }, limit: 1 });
    if (prior.items.length > 0) {
      const first = prior.items[0];
      if (first.session_id !== row.session_id || first.amount !== amount) {
        throw fail('conflict', 'this refund_key was already used for another refund');
      }
      return { status: first.status, refunded: first.amount };
    }
    if (row.status !== 'captured' && row.status !== 'refunded') {
      throw fail('refund_rejected', 'only a captured session can be refunded');
    }
    const wanted = minor(amount, 'amount');
    const already = await refundedSoFar(ctx, row.session_id);
    if (wanted + already > minor(row.captured, 'captured')) {
      throw fail('refund_rejected', 'the refund is more than the captured amount');
    }
    const nextStatus = wanted + already >= minor(row.captured, 'captured') ? 'refunded' : row.status;
    const made = await ctx.sdk.data.insert_if_absent({
      table: 'refunds',
      key: ['refund_key'],
      row: {
        refund_key: refundKey,
        session_id: row.session_id,
        amount,
        status: nextStatus,
      },
    });
    if (!made.inserted) {
      const existing = made.row;
      if (existing.session_id !== row.session_id || existing.amount !== amount) {
        throw fail('conflict', 'this refund_key was already used for another refund');
      }
      return { status: existing.status, refunded: existing.amount };
    }
    const next = nextStatus === row.status ? row : await setStatus(ctx, row, { status: nextStatus });
    return { status: next.status, refunded: amount };
  },
  async getStatus(input, ctx) {
    const row = await load(ctx, input.session_id);
    return {
      session_id: row.session_id,
      order_id: row.order_id,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      captured: row.captured,
    };
  },
  async handleWebhook(input, ctx) {
    const expected = await ctx.sdk.crypto.hmac({ secret: 'webhook_secret', data_text: input.body_text });
    if (!(await ctx.sdk.crypto.compare({ a: expected, b: input.headers['x-signature'] ?? '' }))) {
      return { status: 401, body_text: '{"error":"bad_signature"}' };
    }
    let event;
    try {
      event = JSON.parse(input.body_text);
    } catch {
      return { status: 400, body_text: '{"error":"bad_json"}' };
    }
    if (typeof event?.id !== 'string' || typeof event.session_id !== 'string' || !STATUSES.includes(event.status)) {
      return { status: 400, body_text: '{"error":"bad_event"}' };
    }
    const row = await load(ctx, event.session_id);
    let patch;
    try {
      patch = patchFor(row, event);
    } catch {
      return { status: 400, body_text: '{"error":"bad_event"}' };
    }
    try {
      await ctx.sdk.data.batch({
        preconditions: [{ kind: 'row_absent', table: 'events', key: { event_id: event.id } }],
        operations: [
          { op: 'insert', table: 'events', row: { event_id: event.id } },
          { op: 'update', table: 'sessions', id: row.id, patch, expected_version: row.version },
        ],
      });
    } catch (error) {
      if (error.code === 'precondition_failed') return { status: 200, body_text: '{"duplicate":true}' };
      throw error;
    }
    await ctx.sdk.events.emit('payment.status_changed', { session_id: event.session_id, status: event.status });
    return { status: 200, body_text: '{"duplicate":false}' };
  },
};
