import type { Plain, PluginContext, PluginModule } from '#sdk';

type Row = {
  id: string;
  version: number;
  payload?: Plain;
  calls?: Plain;
} & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

const FULFILLMENT_MOVES: Record<string, string[]> = {
  unfulfilled: ['partially_fulfilled', 'shipped'],
  partially_fulfilled: ['partially_fulfilled', 'shipped'],
  shipped: ['delivered'],
  delivered: [],
  fulfilled: [],
  canceled: [],
};

/** Side-channel call log so concurrent service calls do not race on stub_orders.version.
 * Stored on globalThis so the host-loaded plugin and the test import share one map. */
type CallLog = Map<string, Array<Record<string, Plain>>>;
const CALL_LOG_KEY = '__fulfillment_records_orders_stub_calls';

function getCallLog(): CallLog {
  const g = globalThis as unknown as Record<string, CallLog | undefined>;
  const existing = g[CALL_LOG_KEY];
  if (existing) return existing;
  const created: CallLog = new Map();
  g[CALL_LOG_KEY] = created;
  return created;
}

async function listAll(sdk: PluginContext['sdk']): Promise<Row[]> {
  const items: Row[] = [];
  let cursor: string | null = null;
  do {
    const page = await sdk.data.list({ table: 'stub_orders', limit: 200, cursor });
    items.push(...(page.items as unknown as Row[]));
    cursor = page.next_cursor;
  } while (cursor !== null);
  return items;
}

async function loadStub(sdk: PluginContext['sdk'], orderId: string): Promise<Row | null> {
  const rows = await listAll(sdk);
  return rows.find((row) => String((row.payload as { id?: string }).id) === orderId) ?? null;
}

async function requireStub(sdk: PluginContext['sdk'], orderId: string): Promise<Row> {
  const row = await loadStub(sdk, orderId);
  if (row === null) throw fail('not_found', `order ${orderId} was not found`);
  return row;
}

function recordCall(orderId: string, service: string, input: Record<string, Plain>): void {
  const callLog = getCallLog();
  const calls = callLog.get(orderId) ?? [];
  calls.push({ service, input });
  callLog.set(orderId, calls);
}

export function callsFor(orderId: string): Array<Record<string, Plain>> {
  return [...(getCallLog().get(orderId) ?? [])];
}

export function clearCalls(orderId?: string): void {
  const callLog = getCallLog();
  if (orderId === undefined) callLog.clear();
  else callLog.delete(orderId);
}

function payloadOf(row: Row): Record<string, Plain> {
  return (row.payload ?? {}) as Record<string, Plain>;
}

function serviceError(payload: Record<string, Plain>, service: string): never | null {
  const errors = asRecord(payload.errors);
  if (errors === null) return null;
  const entry = asRecord(errors[service]);
  if (entry === null) return null;
  const code = typeof entry.code === 'string' ? entry.code : 'conflict';
  const message = typeof entry.message === 'string' ? entry.message : `${service} failed`;
  const details = asRecord(entry.details) ?? undefined;
  throw fail(code, message, details ?? undefined);
}

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async seedOrder(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const body = asRecord(input) ?? {};
    const id = typeof body.id === 'string' ? body.id : `ord_${Date.now()}`;
    const payload = {
      id,
      number: body.number ?? null,
      state: body.state ?? 'open',
      payment_state: body.payment_state ?? 'authorized',
      fulfillment_state: body.fulfillment_state ?? 'unfulfilled',
      currency: body.currency ?? 'USD',
      customer_id: body.customer_id ?? null,
      email_hash: body.email_hash ?? null,
      lines: body.lines ?? [],
      changes: body.changes ?? [],
      change_count: typeof body.change_count === 'number' ? body.change_count : 0,
      cancel_result: body.cancel_result ?? null,
      refund_result: body.refund_result ?? null,
      contact_result: body.contact_result ?? null,
      errors: body.errors ?? null,
    };
    clearCalls(id);
    const row = (await ctx.sdk.data.insert({
      table: 'stub_orders',
      row: { payload, calls: [] },
    })) as unknown as Row;
    return { id, stub_id: row.id, payload };
  },

  async getOrderForStaff(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await requireStub(ctx.sdk, orderId);
    recordCall(orderId, 'get_order_for_staff', input);
    const payload = payloadOf(row);
    const lines = Array.isArray(payload.lines) ? payload.lines : [];
    return {
      order: {
        id: payload.id,
        number: payload.number ?? null,
        state: payload.state,
        payment_state: payload.payment_state,
        fulfillment_state: payload.fulfillment_state,
        currency: payload.currency,
        customer_id: payload.customer_id ?? null,
        lines,
      },
    };
  },

  async listOrderChanges(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await requireStub(ctx.sdk, orderId);
    recordCall(orderId, 'list_order_changes', input);
    const payload = payloadOf(row);
    const stored = (Array.isArray(payload.changes) ? payload.changes : []) as Array<Record<string, Plain>>;
    const changeCount = typeof payload.change_count === 'number' ? payload.change_count : 0;
    const synthesized =
      changeCount > 0
        ? Array.from({ length: changeCount }, (_, index) => ({
            id: `syn_${index}`,
            seq: index + 1,
            kind: 'transition',
            summary: { n: index },
            actor: 'staff',
            at: `2026-03-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
            created_at: `2026-03-01T00:00:${String(index % 60).padStart(2, '0')}.000Z`,
          }))
        : [];
    const all = [...stored, ...synthesized];
    const filtered = all.filter((item) => item.kind !== 'contact_index');
    const limit = typeof input.limit === 'number' ? input.limit : 50;
    let start = 0;
    if (typeof input.cursor === 'string' && input.cursor !== '') {
      const idx = filtered.findIndex((item) => String(item.id) === input.cursor);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const page = filtered.slice(start, start + limit);
    const next = start + limit < filtered.length ? String(page[page.length - 1]?.id ?? '') : null;
    return { items: page, next_cursor: next === '' ? null : next };
  },

  async listByEmailHash(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const emailHash = typeof input.email_hash === 'string' ? input.email_hash : '';
    const rows = await listAll(ctx.sdk);
    const matching = rows
      .map((row) => payloadOf(row))
      .filter((payload) => String(payload.email_hash ?? '') === emailHash);
    for (const payload of matching) {
      serviceError(payload, 'list_by_email_hash');
    }
    for (const row of rows) {
      if (String(payloadOf(row).email_hash ?? '') === emailHash) {
        recordCall(emailHash, 'list_by_email_hash', input);
        break;
      }
    }
    const limit = typeof input.limit === 'number' ? input.limit : 50;
    let start = 0;
    if (typeof input.cursor === 'string' && input.cursor !== '') {
      const idx = matching.findIndex((item) => String(item.id) === input.cursor);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const page = matching.slice(start, start + limit);
    const next = start + limit < matching.length ? String(page[page.length - 1]?.id ?? '') : null;
    return {
      items: page.map((item) => ({ id: item.id, ...item })),
      next_cursor: next === '' ? null : next,
    };
  },

  async listByCustomer(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const customerId = typeof input.customer_id === 'string' ? input.customer_id : '';
    const rows = await listAll(ctx.sdk);
    const matching = rows
      .map((row) => payloadOf(row))
      .filter((payload) => String(payload.customer_id ?? '') === customerId);
    for (const payload of matching) {
      serviceError(payload, 'list_by_customer');
    }
    for (const row of rows) {
      if (String(payloadOf(row).customer_id ?? '') === customerId) {
        recordCall(customerId, 'list_by_customer', input);
        break;
      }
    }
    const limit = typeof input.limit === 'number' ? input.limit : 50;
    let start = 0;
    if (typeof input.cursor === 'string' && input.cursor !== '') {
      const idx = matching.findIndex((item) => String(item.id) === input.cursor);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const page = matching.slice(start, start + limit);
    const next = start + limit < matching.length ? String(page[page.length - 1]?.id ?? '') : null;
    return {
      items: page.map((item) => ({ id: item.id, ...item })),
      next_cursor: next === '' ? null : next,
    };
  },

  async setFulfillmentState(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const to = typeof input.to === 'string' ? input.to : '';
    const row = await requireStub(ctx.sdk, orderId);
    recordCall(orderId, 'set_fulfillment_state', input);
    serviceError(payloadOf(row), 'set_fulfillment_state');
    const payload = payloadOf(row);
    const previous = String(payload.fulfillment_state ?? 'unfulfilled');
    if (previous === to) {
      return {
        order: {
          id: payload.id,
          state: payload.state,
          payment_state: payload.payment_state,
          fulfillment_state: previous,
        },
        previous,
        replayed: true,
        capture: null,
      };
    }
    const allowed = FULFILLMENT_MOVES[previous] ?? [];
    if (!allowed.includes(to)) {
      throw fail('conflict', `cannot move fulfillment from ${previous} to ${to}`, {
        from: previous,
        to,
        allowed,
      });
    }
    if (String(payload.state) !== 'open') {
      throw fail('conflict', 'order must be open to update fulfillment state', {
        reason: 'order_not_open',
      });
    }
    const nextPayload = { ...payload, fulfillment_state: to } as Record<string, Plain>;
    await ctx.sdk.data.update({
      table: 'stub_orders',
      id: row.id,
      expected_version: row.version,
      patch: { payload: nextPayload },
    });
    return {
      order: {
        id: payload.id,
        state: payload.state,
        payment_state: payload.payment_state,
        fulfillment_state: to,
      },
      previous,
      replayed: false,
      capture: null,
    };
  },

  async updateOrderContact(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await requireStub(ctx.sdk, orderId);
    recordCall(orderId, 'update_order_contact', input);
    serviceError(payloadOf(row), 'update_order_contact');
    const payload = payloadOf(row);
    const result = asRecord(payload.contact_result) ?? { updated: true };
    return result;
  },

  async refundOrder(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await requireStub(ctx.sdk, orderId);
    recordCall(orderId, 'refund_order', input);
    serviceError(payloadOf(row), 'refund_order');
    const payload = payloadOf(row);
    const result = asRecord(payload.refund_result);
    if (result !== null) return result;
    return {
      refunded: input.amount,
      replayed: false,
      parts: [{ amount: input.amount }],
    };
  },

  async cancelOrder(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await requireStub(ctx.sdk, orderId);
    recordCall(orderId, 'cancel_order', input);
    serviceError(payloadOf(row), 'cancel_order');
    const payload = payloadOf(row);
    if (String(payload.state) === 'canceled') {
      return { canceled: true, replayed: true, inventory: null };
    }
    const canned = asRecord(payload.cancel_result);
    if (canned !== null) return canned;
    const nextPayload = { ...payload, state: 'canceled' };
    await ctx.sdk.data.update({
      table: 'stub_orders',
      id: row.id,
      expected_version: row.version,
      patch: { payload: nextPayload },
    });
    return { canceled: true, replayed: false, inventory: { restocked: true } };
  },
};
