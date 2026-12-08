import type { Plain, PluginContext, PluginModule } from '#sdk';

type Row = {
  id: string;
  version: number;
  payload?: Plain;
  calls?: Plain;
  return_state?: Plain;
} & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

type CallLog = Map<string, Array<Record<string, Plain>>>;
const CALL_LOG_KEY = '__returns_orders_stub_calls';
const REFUND_KEYS = '__returns_orders_stub_refunds';
const REJECT_KEYS = '__returns_orders_stub_reject';
const MIRROR_FAIL_KEYS = '__returns_orders_stub_mirror_fail';

const ALLOWED: Record<string, string[]> = {
  none: ['requested'],
  requested: ['approved', 'rejected', 'canceled', 'received', 'refunded'],
  approved: ['received', 'refunded', 'canceled'],
  received: ['refunded', 'closed'],
  rejected: ['requested'],
  canceled: ['requested'],
  refunded: ['requested'],
  closed: ['requested'],
};

function getCallLog(): CallLog {
  const g = globalThis as unknown as Record<string, CallLog | undefined>;
  const existing = g[CALL_LOG_KEY];
  if (existing) return existing;
  const created: CallLog = new Map();
  g[CALL_LOG_KEY] = created;
  return created;
}

function getRefunds(): Map<string, string> {
  const g = globalThis as unknown as Record<string, Map<string, string> | undefined>;
  const existing = g[REFUND_KEYS];
  if (existing) return existing;
  const created = new Map<string, string>();
  g[REFUND_KEYS] = created;
  return created;
}

function getRejects(): Set<string> {
  const g = globalThis as unknown as Record<string, Set<string> | undefined>;
  const existing = g[REJECT_KEYS];
  if (existing) return existing;
  const created = new Set<string>();
  g[REJECT_KEYS] = created;
  return created;
}

function getMirrorFails(): Set<string> {
  const g = globalThis as unknown as Record<string, Set<string> | undefined>;
  const existing = g[MIRROR_FAIL_KEYS];
  if (existing) return existing;
  const created = new Set<string>();
  g[MIRROR_FAIL_KEYS] = created;
  return created;
}

function asRecord(value: unknown): Record<string, Plain> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, Plain>;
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
  if (orderId === undefined) {
    callLog.clear();
    getRefunds().clear();
  } else callLog.delete(orderId);
}

export function readCalls(orderId?: string): Array<Record<string, Plain>> {
  if (orderId !== undefined) return callsFor(orderId);
  const all: Array<Record<string, Plain>> = [];
  for (const [id, calls] of getCallLog()) {
    for (const call of calls) all.push({ order_id: id, ...call });
  }
  return all;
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
    const payload = { ...body, id };
    clearCalls(id);
    const row = (await ctx.sdk.data.insert({
      table: 'stub_orders',
      row: { payload, calls: [], return_state: 'none' },
    })) as unknown as Row;
    return { id, stub_id: row.id, payload };
  },

  async getOrderDocumentView(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await loadStub(ctx.sdk, orderId);
    if (row === null) throw fail('not_found', `order ${orderId} was not found`);
    recordCall(orderId, 'get_order_document_view', input);
    const payload = { ...((row.payload ?? {}) as Record<string, Plain>) };
    return { order: payload };
  },

  async peekReturnState(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await loadStub(ctx.sdk, orderId);
    if (row === null) throw fail('not_found', `order ${orderId} was not found`);
    return { return_state: typeof row.return_state === 'string' ? row.return_state : 'none' };
  },

  async seedMirrorFailOnce(input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    getMirrorFails().add(orderId);
    return { ok: true };
  },

  async setReturnState(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const to = typeof input.to === 'string' ? input.to : '';
    const row = await loadStub(ctx.sdk, orderId);
    if (row === null) throw fail('not_found', `order ${orderId} was not found`);
    recordCall(orderId, 'set_return_state', input);
    if (getMirrorFails().has(orderId)) {
      getMirrorFails().delete(orderId);
      throw fail('conflict', 'mirror unavailable', { reason: 'mirror_unavailable' });
    }
    const previous = typeof row.return_state === 'string' ? row.return_state : 'none';
    if (previous === to) {
      return { order: { id: orderId, return_state: to }, previous, replayed: true };
    }
    const allowed = ALLOWED[previous] ?? [];
    if (!allowed.includes(to)) {
      throw fail('conflict', `cannot move return state from ${previous} to ${to}`, {
        from: previous,
        to,
        allowed,
      });
    }
    await ctx.sdk.data.update({
      table: 'stub_orders',
      id: row.id,
      expected_version: row.version,
      patch: { return_state: to },
    });
    return { order: { id: orderId, return_state: to }, previous, replayed: false };
  },

  async seedRefundReject(input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    getRejects().add(orderId);
    return { ok: true };
  },

  async refundOrder(input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const amount = typeof input.amount === 'string' ? input.amount : '';
    const refundKey = typeof input.refund_key === 'string' ? input.refund_key : '';
    if (getRejects().has(orderId)) {
      recordCall(orderId, 'refund_order', input);
      throw fail('refund_rejected', 'payment refused the refund');
    }
    recordCall(orderId, 'refund_order', input);
    const refunds = getRefunds();
    const prior = refunds.get(refundKey);
    if (prior !== undefined) {
      return { refunded: prior, replayed: true, parts: [] };
    }
    refunds.set(refundKey, amount);
    return { refunded: amount, parts: [] };
  },

  async readCalls(input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : undefined;
    return { calls: readCalls(orderId) };
  },
};
