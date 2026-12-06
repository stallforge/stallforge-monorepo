import type { Plain, PluginContext, PluginModule } from '#sdk';
import { parseMinor } from '#sdk/money';

type Row = { id: string; version: number; created_at: string; updated_at: string } & Record<string, Plain>;

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

function amountOf(value: unknown, label: string): string {
  if (typeof value !== 'string') throw fail('bad_input', `${label} must be a digit string of minor units`);
  try {
    parseMinor(value, label);
  } catch {
    throw fail('bad_input', `${label} must be a digit string of minor units`);
  }
  return value;
}

async function loadSession(ctx: PluginContext, sessionId: unknown): Promise<Row> {
  const page = await ctx.sdk.data.list({
    table: 'sessions',
    where: { session_id: String(sessionId) },
    limit: 1,
  });
  if (page.items.length === 0) throw fail('not_found', `session ${String(sessionId)} was not found`);
  return page.items[0] as Row;
}

async function setStatus(ctx: PluginContext, row: Row, patch: Record<string, Plain>): Promise<Row> {
  const next = (await ctx.sdk.data.update({
    table: 'sessions',
    id: row.id,
    patch,
    expected_version: row.version,
  })) as Row;
  await ctx.sdk.events.emit('payment.status_changed', {
    session_id: next.session_id,
    status: next.status,
  });
  return next;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

const AUTHORIZE_ANSWERED = new Set(['pending', 'authorized', 'captured', 'declined', 'canceled', 'refunded']);
const FAIL_TOKENS = new Set(['fail', 'tok_fail']);
const PENDING_TOKENS = new Set(['pending', 'tok_pending']);

function authorizeAnswer(status: string) {
  return { status, code: status === 'declined' ? 'card_declined' : null, redirect_url: null };
}

async function refundedSoFar(ctx: PluginContext, sessionId: string): Promise<bigint> {
  let total = 0n;
  let cursor: string | null = null;
  do {
    const page = await ctx.sdk.data.list({ table: 'refunds', where: { session_id: sessionId }, limit: 200, cursor });
    for (const item of page.items as Row[]) total += parseMinor(String(item.amount), 'amount');
    cursor = page.next_cursor;
  } while (cursor);
  return total;
}

export const handlers = {
  // The order_id the caller sends is this provider's key: one session per key.
  async createSession(input: Record<string, unknown>, ctx: PluginContext) {
    const amount = amountOf(input.amount, 'amount');
    const orderId = String(input.order_id);
    const captureMethod = input.capture_method === 'manual' ? 'manual' : 'automatic';
    if (input.test_mode === true) {
      // Manual provider has no sandbox credentials to refuse.
    }
    const claimed = await ctx.sdk.data.insert_if_absent({
      table: 'sessions',
      key: ['order_id'],
      row: {
        order_id: orderId,
        status: 'created',
        amount,
        currency: String(input.currency),
        capture_method: captureMethod,
        captured: '0',
      },
    });
    let row = claimed.row as Row;
    // A first call that stopped before naming the session is finished by the repeat.
    if (row.session_id === null || row.session_id === undefined) {
      row = await setStatus(ctx, row, { session_id: `ps_${row.id}` });
    }
    return {
      session_id: String(row.session_id),
      status: 'created' as const,
      client: null,
    };
  },

  async authorize(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadSession(ctx, input.session_id);
    const hasToken = typeof input.token === 'string' && input.token.length > 0;
    const hasPayload = input.provider_payload !== undefined && input.provider_payload !== null;
    if (!hasToken && !hasPayload) throw fail('bad_input', 'authorize needs token or provider_payload');
    // A session already answered keeps its answer; a repeat has no second effect.
    if (AUTHORIZE_ANSWERED.has(String(row.status))) return authorizeAnswer(String(row.status));
    // Token convention: `fail` declines and `pending` answers pending; anything else authorizes.
    let status = 'authorized';
    if (hasToken && FAIL_TOKENS.has(String(input.token))) status = 'declined';
    else if (hasToken && PENDING_TOKENS.has(String(input.token))) status = 'pending';
    const next = await setStatus(ctx, row, { status });
    return authorizeAnswer(String(next.status));
  },

  async completeAction(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadSession(ctx, input.session_id);
    if (row.status !== 'requires_action') throw fail('bad_input', 'the session is not waiting for an action');
    const next = await setStatus(ctx, row, { status: 'authorized' });
    return { status: next.status };
  },

  // The session is the capture key: one capture per session, a repeat returns the first result.
  async capture(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadSession(ctx, input.session_id);
    if (row.status === 'captured' || row.status === 'refunded') {
      return { status: 'captured', captured: String(row.captured) };
    }
    if (row.status !== 'authorized') throw fail('bad_input', 'only an authorized session can be captured');
    const amount = input.amount === undefined ? String(row.amount) : amountOf(input.amount, 'amount');
    if (parseMinor(amount, 'amount') > parseMinor(String(row.amount), 'amount')) {
      throw fail('bad_input', 'capture is more than the authorized amount');
    }
    const next = await setStatus(ctx, row, { status: 'captured', captured: amount });
    return { status: next.status, captured: String(next.captured) };
  },

  async voidPayment(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadSession(ctx, input.session_id);
    if (row.status === 'canceled') return { status: 'canceled' };
    if (row.status === 'captured' || row.status === 'refunded') {
      throw fail('not_supported', 'a captured payment cannot be voided');
    }
    const next = await setStatus(ctx, row, { status: 'canceled' });
    return { status: next.status };
  },

  async refund(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadSession(ctx, input.session_id);
    const refundKey = String(input.refund_key);
    const amount = amountOf(input.amount, 'amount');
    const prior = await ctx.sdk.data.list({
      table: 'refunds',
      where: { refund_key: refundKey },
      limit: 1,
    });
    if (prior.items.length > 0) {
      const first = prior.items[0] as Row;
      return { status: String(first.status), refunded: String(first.amount) };
    }
    if (row.status !== 'captured' && row.status !== 'refunded') {
      throw fail('refund_rejected', 'only a captured session can be refunded');
    }
    const left = parseMinor(String(row.captured), 'captured') - (await refundedSoFar(ctx, String(row.session_id)));
    if (parseMinor(amount, 'amount') > left) {
      throw fail('refund_rejected', 'the refund is more than the captured amount left');
    }
    const next = row.status === 'refunded' ? row : await setStatus(ctx, row, { status: 'refunded' });
    await ctx.sdk.data.insert({
      table: 'refunds',
      row: {
        refund_key: refundKey,
        session_id: String(row.session_id),
        amount,
        status: next.status,
      },
    });
    return { status: String(next.status), refunded: amount };
  },

  async getStatus(input: Record<string, unknown>, ctx: PluginContext) {
    const row = await loadSession(ctx, input.session_id);
    return {
      session_id: String(row.session_id),
      order_id: String(row.order_id),
      status: String(row.status),
      amount: String(row.amount),
      currency: String(row.currency),
      captured: String(row.captured),
    };
  },

  async handleWebhook(_input: Record<string, unknown>, _ctx: PluginContext) {
    // Manual provider has no provider events; acknowledge every delivery.
    return { status: 200, body_text: '' };
  },
};
