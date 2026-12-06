// Razorpay hosted Checkout behind the payment contract. The browser never decides a payment: authorize checks the
// Checkout signature against the Razorpay order id this plugin stored, then reads the payment back from Razorpay.
// Razorpay has no void call, so a payment that holds money answers voidPayment with not_supported and the checkout's
// undo captures and refunds instead.
import type { Plain, PluginModule } from '#sdk';
import {
  type Ctx,
  capturePayment,
  codeOf,
  col,
  createOrder,
  fail,
  fetchPayment,
  type Row,
  type RzpPayment,
  refundIdempotencyKey,
  refundPayment,
  text,
} from './razorpay.ts';
import { fromPayment, isPaid } from './status.ts';

const MINOR = /^[1-9][0-9]{0,15}$/;
const RECEIPT = /^[\x21-\x7e]{1,40}$/;
const PAYMENT_ID = /^pay_[A-Za-z0-9]{1,64}$/;
const SIGNATURE = /^[0-9a-f]{64}$/;
const CURRENCY = 'INR';
const ROUNDS = 3;

type Input = Record<string, Plain>;

function record(value: unknown): Record<string, Plain> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, Plain>) : null;
}

async function loadSession(ctx: Ctx, sessionId: unknown): Promise<Row> {
  const page = await ctx.sdk.data.list({ table: 'sessions', where: { session_id: text(sessionId) }, limit: 1 });
  const row = page.items[0] as Row | undefined;
  if (row === undefined) throw fail('not_found', `session ${text(sessionId)} was not found`);
  return row;
}

// Writes a patch with the version guard and announces the status when it changed.
async function settle(ctx: Ctx, row: Row, patch: Record<string, string>): Promise<Row> {
  const next = (await ctx.sdk.data.update({
    table: 'sessions',
    id: row.id,
    patch,
    expected_version: row.version,
  })) as Row;
  if (patch.status !== undefined && patch.status !== col(row, 'status')) {
    await ctx.sdk.events.emit('payment.status_changed', { session_id: col(next, 'session_id'), status: patch.status });
  }
  return next;
}

// Re-reads the session and applies a patch until no other writer got in between.
async function patchSession(ctx: Ctx, sessionId: string, build: (row: Row) => Record<string, string>): Promise<Row> {
  for (let round = 0; round < ROUNDS; round += 1) {
    const row = await loadSession(ctx, sessionId);
    try {
      return await settle(ctx, row, build(row));
    } catch (error) {
      if (codeOf(error) !== 'version_conflict') throw error;
    }
  }
  throw fail('conflict', 'the session kept changing');
}

const answer = (status: string, code: string | null = null) => ({ status, code, redirect_url: null });

// The fields a known Razorpay payment writes on the session.
function paymentPatch(payment: RzpPayment, status: string): Record<string, string> {
  return {
    status,
    rzp_payment_id: payment.id,
    paid_amount: payment.amount,
    paid_currency: payment.currency,
    ...(status === 'captured' ? { captured: payment.amount } : {}),
  };
}

function client(keyId: string, row: Row) {
  return {
    key_id: keyId,
    order_id: col(row, 'rzp_order_id'),
    amount: col(row, 'amount'),
    currency: col(row, 'currency'),
  };
}

async function keyFor(ctx: Ctx, testMode: boolean): Promise<string> {
  const keyId = await ctx.sdk.settings.get('key_id');
  if (typeof keyId !== 'string' || keyId === '') throw fail('not_configured', 'the Razorpay key id is not set');
  const isTest = keyId.startsWith('rzp_test_');
  const isLive = keyId.startsWith('rzp_live_');
  if (testMode ? !isTest : !isLive) {
    throw fail(
      'not_configured',
      testMode ? 'test mode needs an rzp_test_ key id' : 'live mode needs an rzp_live_ key id',
    );
  }
  return keyId;
}

async function refundedByLedger(ctx: Ctx, sessionId: string, exceptKey: string): Promise<bigint> {
  let total = 0n;
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({ table: 'refunds', where: { session_id: sessionId }, limit: 200, cursor });
    for (const item of page.items as Row[]) {
      if (col(item, 'status') === 'done' && col(item, 'refund_key') !== exceptKey) total += BigInt(col(item, 'amount'));
    }
    cursor = page.next_cursor;
  } while (cursor);
  return total;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  // order_id is the caller's key for this payment and becomes the Razorpay receipt, so it is unique at Razorpay.
  async createSession(input: Input, ctx: Ctx) {
    const orderRef = text(input.order_id);
    const amount = text(input.amount);
    const currency = text(input.currency);
    if (!RECEIPT.test(orderRef)) throw fail('bad_input', 'order_id must be 1 to 40 printable ASCII characters');
    if (currency !== CURRENCY) throw fail('bad_input', 'this provider takes INR only');
    if (!MINOR.test(amount)) throw fail('bad_input', 'amount must be a positive string of paise');
    const keyId = await keyFor(ctx, input.test_mode === true);

    const suffix = (await ctx.sdk.crypto.random_bytes({ length: 12 })).replace(/[^A-Za-z0-9]/g, 'x');
    // The row goes in before Razorpay is called, so a concurrent call for the same order finds it and never
    // creates a second Razorpay order.
    const made = await ctx.sdk.data.insert_if_absent({
      table: 'sessions',
      key: ['order_ref'],
      row: {
        session_id: `ps_${suffix}`,
        order_ref: orderRef,
        rzp_order_id: '',
        rzp_payment_id: '',
        status: 'created',
        amount,
        currency,
        capture_method: input.capture_method === 'manual' ? 'manual' : 'automatic',
        paid_amount: '0',
        paid_currency: '',
        captured: '0',
        refunded: '0',
      },
    });
    const row = made.row as Row;
    if (col(row, 'amount') !== amount || col(row, 'currency') !== currency) {
      throw fail('conflict', 'this order was already opened with another amount or currency');
    }
    if (col(row, 'rzp_order_id') !== '') {
      return { session_id: col(row, 'session_id'), status: col(row, 'status'), client: client(keyId, row) };
    }
    if (!made.inserted) throw fail('conflict', 'another call is opening this payment session');

    let order: { id: string };
    try {
      order = await createOrder(ctx, { amount, currency, receipt: orderRef });
    } catch (error) {
      // Nothing is held at Razorpay for this row, so a later call may try again.
      await ctx.sdk.data.delete({ table: 'sessions', id: row.id });
      throw error;
    }
    const opened = (await ctx.sdk.data.update({
      table: 'sessions',
      id: row.id,
      patch: { rzp_order_id: order.id },
      expected_version: row.version,
    })) as Row;
    await ctx.sdk.events.emit('payment.status_changed', { session_id: col(opened, 'session_id'), status: 'created' });
    return { session_id: col(opened, 'session_id'), status: 'created', client: client(keyId, opened) };
  },

  async authorize(input: Input, ctx: Ctx) {
    const row = await loadSession(ctx, input.session_id);
    const stored = col(row, 'status');
    if (col(row, 'rzp_payment_id') !== '' && (isPaid(stored) || stored === 'refunded')) return answer(stored);
    const payload = record(input.provider_payload);
    if (payload === null) {
      // A token is not how Razorpay pays: the session keeps waiting for the Checkout result.
      if (text(input.token) !== '') return answer(stored);
      throw fail('bad_input', 'authorize needs the Razorpay Checkout values in provider_payload');
    }
    const paymentId = text(payload.razorpay_payment_id);
    const signature = text(payload.razorpay_signature);
    if (!PAYMENT_ID.test(paymentId) || !SIGNATURE.test(signature)) {
      throw fail('bad_input', 'provider_payload needs razorpay_payment_id and a hex razorpay_signature');
    }
    const orderId = col(row, 'rzp_order_id');
    if (orderId === '') throw fail('conflict', 'this payment session has no Razorpay order yet');

    // The signature covers the order id this plugin stored, never the one in the browser's payload.
    const expected = await ctx.sdk.crypto.hmac({
      secret: 'key_secret',
      data_text: `${orderId}|${paymentId}`,
      encoding: 'hex',
    });
    if (!(await ctx.sdk.crypto.compare({ a: expected, b: signature }))) return answer('declined', 'signature_mismatch');

    const payment = await fetchPayment(ctx, paymentId);
    if (payment.order_id !== orderId) return answer('declined', 'verification_failed');
    const status = fromPayment(payment.status);
    if (status === 'declined') {
      if (stored !== 'declined') await settle(ctx, row, { status: 'declined' });
      return answer('declined', 'card_declined');
    }
    if (status !== 'authorized' && status !== 'captured') return answer('declined', 'verification_failed');

    let current = await settle(ctx, row, paymentPatch(payment, status));
    // A paid amount or currency that differs from the session is kept and reported by getStatus, and is not
    // captured: the checkout's amount check sees the difference and undoes the payment.
    const matches = payment.amount === col(row, 'amount') && payment.currency === col(row, 'currency');
    if (status === 'authorized' && col(row, 'capture_method') === 'automatic' && matches) {
      const captured = await captureOnce(ctx, current);
      if (captured !== null) current = captured;
    }
    return answer(col(current, 'status'));
  },

  async completeAction(input: Input, ctx: Ctx) {
    const row = await loadSession(ctx, input.session_id);
    const paymentId = col(row, 'rzp_payment_id');
    if (paymentId === '') return { status: col(row, 'status') };
    const payment = await fetchPayment(ctx, paymentId);
    const status = fromPayment(payment.status);
    if (status === null || status === col(row, 'status')) return { status: col(row, 'status') };
    await settle(ctx, row, paymentPatch(payment, status));
    return { status };
  },

  async capture(input: Input, ctx: Ctx) {
    const row = await loadSession(ctx, input.session_id);
    const status = col(row, 'status');
    const paid = col(row, 'paid_amount');
    if (input.amount !== undefined && input.amount !== paid) {
      throw fail('bad_input', 'Razorpay captures the whole authorized amount only');
    }
    if (status === 'captured') return { status, captured: col(row, 'captured') };
    if (status !== 'authorized') throw fail('bad_input', 'only an authorized payment can be captured');
    const captured = await captureOnce(ctx, row, { strict: true });
    return { status: 'captured', captured: col(captured ?? row, 'captured') };
  },

  async voidPayment(input: Input, ctx: Ctx) {
    const row = await loadSession(ctx, input.session_id);
    const status = col(row, 'status');
    // A session nobody paid holds no money at Razorpay, so it is canceled here and calls nothing.
    if (col(row, 'rzp_payment_id') === '' && !isPaid(status) && status !== 'refunded') {
      if (status === 'canceled') return { status };
      await settle(ctx, row, { status: 'canceled' });
      return { status: 'canceled' };
    }
    throw fail('not_supported', 'Razorpay cannot void a payment; capture and refund it instead');
  },

  async refund(input: Input, ctx: Ctx) {
    const row = await loadSession(ctx, input.session_id);
    const sessionId = col(row, 'session_id');
    const amount = text(input.amount);
    const key = text(input.refund_key);
    if (!MINOR.test(amount) || key === '') throw fail('bad_input', 'refund needs a positive amount and a refund_key');

    const prior = (await ctx.sdk.data.list({ table: 'refunds', where: { refund_key: key }, limit: 1 })).items[0] as
      | Row
      | undefined;
    if (prior !== undefined && (col(prior, 'session_id') !== sessionId || col(prior, 'amount') !== amount)) {
      throw fail('conflict', 'this refund_key was used for another refund');
    }
    if (prior !== undefined && col(prior, 'status') === 'done') return { status: col(row, 'status'), refunded: amount };

    let ledger = prior;
    if (ledger === undefined) {
      const status = col(row, 'status');
      if (col(row, 'rzp_payment_id') === '' || (status !== 'captured' && status !== 'refunded')) {
        throw fail('refund_rejected', 'only a captured payment can be refunded');
      }
      const done = await refundedByLedger(ctx, sessionId, key);
      if (BigInt(amount) > BigInt(col(row, 'captured')) - done) {
        throw fail('refund_rejected', 'the refund is more than the captured amount still held');
      }
      const made = await ctx.sdk.data.insert_if_absent({
        table: 'refunds',
        key: ['refund_key'],
        row: {
          refund_key: key,
          session_id: sessionId,
          amount,
          refunded_before: done.toString(),
          status: 'pending',
          rzp_refund_id: '',
        },
      });
      ledger = made.row as Row;
      if (!made.inserted && (col(ledger, 'session_id') !== sessionId || col(ledger, 'amount') !== amount)) {
        throw fail('conflict', 'this refund_key was used for another refund');
      }
    }

    const paymentId = col(row, 'rzp_payment_id');
    const idempotencyKey = await refundIdempotencyKey(ctx, key);
    let refundId = '';
    if (prior !== undefined) {
      // A pending row means an earlier call may have reached Razorpay. If Razorpay already refunded this amount on
      // top of the refunds this plugin finished, the refund went through and is not sent again.
      const payment = await fetchPayment(ctx, paymentId);
      const done = await refundedByLedger(ctx, sessionId, key);
      if (BigInt(payment.amount_refunded) >= done + BigInt(amount)) refundId = 'confirmed-from-payment';
    }
    if (refundId === '') refundId = (await refundPayment(ctx, paymentId, amount, idempotencyKey)).id;

    await ctx.sdk.data.update({
      table: 'refunds',
      id: ledger.id,
      patch: { status: 'done', rzp_refund_id: refundId },
      expected_version: ledger.version,
    });
    const total = await refundedByLedger(ctx, sessionId, '');
    const next = await patchSession(ctx, sessionId, (current) => {
      const fully = total >= BigInt(col(current, 'captured'));
      return { refunded: total.toString(), status: fully ? 'refunded' : col(current, 'status') };
    });
    return { status: col(next, 'status'), refunded: amount };
  },

  async getStatus(input: Input, ctx: Ctx) {
    const row = await loadSession(ctx, input.session_id);
    const known = col(row, 'rzp_payment_id') !== '';
    return {
      session_id: col(row, 'session_id'),
      order_id: col(row, 'order_ref'),
      status: col(row, 'status'),
      // Once a payment is known, the amount and currency Razorpay holds, so a difference from the session shows.
      amount: known ? col(row, 'paid_amount') : col(row, 'amount'),
      currency: known ? col(row, 'paid_currency') : col(row, 'currency'),
      captured: col(row, 'captured'),
    };
  },

  async handleWebhook() {
    return { status: 503, body_text: '{"error":"webhook_not_ready"}' };
  },
};

// Captures the stored authorized payment once. Razorpay answers 400 for a payment that is no longer authorized (for
// example one the account captured automatically): the payment is read back and a captured one settles. With
// strict, anything else is thrown; otherwise the session stays authorized and null is returned.
async function captureOnce(ctx: Ctx, row: Row, { strict = false } = {}): Promise<Row | null> {
  const paymentId = col(row, 'rzp_payment_id');
  let payment: RzpPayment;
  try {
    payment = await capturePayment(ctx, paymentId, col(row, 'paid_amount'), col(row, 'paid_currency'));
  } catch (error) {
    if (codeOf(error) !== 'bad_input') {
      if (strict) throw error;
      return null;
    }
    payment = await fetchPayment(ctx, paymentId);
    if (payment.status !== 'captured') {
      if (strict) throw error;
      return null;
    }
  }
  return settle(ctx, row, paymentPatch(payment, 'captured'));
}
