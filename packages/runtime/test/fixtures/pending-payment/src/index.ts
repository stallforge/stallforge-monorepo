// A test-only payment provider that accepts a payment as pending. The token tok_pending leaves the session
// pending; any other token authorizes. A staff call to /settle plays the provider's later answer and hands it to
// the orders service, which is how a real provider's webhook handler would do it.
import type { Handlers, PluginModule } from '#sdk';

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });

export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers: Handlers = {
  async createSession(input, ctx) {
    if (typeof input.test_mode !== 'boolean') throw fail('bad_input', 'test_mode is required');
    const row = await ctx.sdk.data.insert({
      table: 'sessions',
      row: {
        order_id: String(input.order_id),
        status: 'created',
        amount: String(input.amount),
        currency: String(input.currency),
        captured: '0',
      },
    });
    return { session_id: row.id, status: 'created' };
  },
  async authorize(input, ctx) {
    const row = await ctx.sdk.data.get({ table: 'sessions', id: String(input.session_id) });
    const status = input.token === 'tok_pending' ? 'pending' : 'authorized';
    await ctx.sdk.data.update({
      table: 'sessions',
      id: row.id,
      patch: { status },
      expected_version: row.version,
    });
    return { status, code: null, redirect_url: null };
  },
  async capture(input, ctx) {
    const row = await ctx.sdk.data.get({ table: 'sessions', id: String(input.session_id) });
    const amount = input.amount === undefined ? String(row.amount) : String(input.amount);
    await ctx.sdk.data.update({
      table: 'sessions',
      id: row.id,
      patch: { status: 'captured', captured: amount },
      expected_version: row.version,
    });
    return { status: 'captured', captured: amount };
  },
  async voidPayment(input, ctx) {
    const row = await ctx.sdk.data.get({ table: 'sessions', id: String(input.session_id) });
    await ctx.sdk.data.update({
      table: 'sessions',
      id: row.id,
      patch: { status: 'canceled' },
      expected_version: row.version,
    });
    return { status: 'canceled' };
  },
  async refund(input, ctx) {
    const row = await ctx.sdk.data.get({ table: 'sessions', id: String(input.session_id) });
    if (BigInt(String(input.amount)) > BigInt(String(row.captured))) {
      throw fail('refund_rejected', 'more than captured');
    }
    return { status: 'refunded', refunded: String(input.amount) };
  },
  async getStatus(input, ctx) {
    const row = await ctx.sdk.data.get({ table: 'sessions', id: String(input.session_id) });
    return {
      session_id: row.id,
      order_id: row.order_id,
      status: row.status,
      amount: row.amount,
      currency: row.currency,
      captured: row.captured,
    };
  },
  async settle(request, ctx) {
    const body = (request.body ?? {}) as { session_id?: string; status?: string };
    if (typeof body.session_id !== 'string' || !['authorized', 'captured', 'failed'].includes(String(body.status))) {
      throw fail('bad_input', 'session_id and a status of authorized, captured or failed are required');
    }
    const row = await ctx.sdk.data.get({ table: 'sessions', id: body.session_id });
    await ctx.sdk.data.update({
      table: 'sessions',
      id: row.id,
      patch: { status: body.status },
      expected_version: row.version,
    });
    const result = await ctx.sdk.plugins.call({
      plugin: 'orders',
      service: 'payment_event',
      input: { provider: ctx.plugin.name, provider_ref: row.id, status: body.status },
    });
    return { status: 200, headers: {}, body: result };
  },
};
