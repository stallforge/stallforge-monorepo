import type { Plain, PluginContext, PluginModule } from '#sdk';

type Row = {
  id: string;
  version: number;
  payload?: Plain;
  calls?: Plain;
} & Record<string, Plain>;

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

type CallLog = Map<string, Array<Record<string, Plain>>>;
const CALL_LOG_KEY = '__invoicing_orders_stub_calls';

function getCallLog(): CallLog {
  const g = globalThis as unknown as Record<string, CallLog | undefined>;
  const existing = g[CALL_LOG_KEY];
  if (existing) return existing;
  const created: CallLog = new Map();
  g[CALL_LOG_KEY] = created;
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
  if (orderId === undefined) callLog.clear();
  else callLog.delete(orderId);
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
      row: { payload, calls: [] },
    })) as unknown as Row;
    return { id, stub_id: row.id, payload };
  },

  async getOrderDocumentView(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const orderId = typeof input.order_id === 'string' ? input.order_id : '';
    const row = await loadStub(ctx.sdk, orderId);
    if (row === null) throw fail('not_found', `order ${orderId} was not found`);
    recordCall(orderId, 'get_order_document_view', input);
    const payload = (row.payload ?? {}) as Record<string, Plain>;
    return { order: payload };
  },
};
