import type { Plain, PluginContext, PluginModule } from '#sdk';

const fail = (code: string, message: string, details?: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, ...(details ? { details } : {}) });

const CALL_KEY = '__returns_inventory_stub_calls';
const FAIL_KEY = '__returns_inventory_stub_failures';

type Call = Record<string, Plain>;

function getCalls(): Call[] {
  const g = globalThis as unknown as Record<string, Call[] | undefined>;
  if (!g[CALL_KEY]) g[CALL_KEY] = [];
  return g[CALL_KEY] as Call[];
}

function getFailures(): Map<string, string> {
  const g = globalThis as unknown as Record<string, Map<string, string> | undefined>;
  if (!g[FAIL_KEY]) g[FAIL_KEY] = new Map();
  return g[FAIL_KEY] as Map<string, string>;
}

export function clearInventoryStub(): void {
  getCalls().length = 0;
  getFailures().clear();
}

export function inventoryCalls(): Call[] {
  return [...getCalls()];
}

// biome-ignore lint/style/noDefaultExport: host contract loads default.activate / default.dispose
export default {
  async activate(_ctx: PluginContext) {},
  async dispose() {},
} satisfies PluginModule;

export const handlers = {
  async seedFailure(input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    const variantId = typeof input.variant_id === 'string' ? input.variant_id : '';
    const reason = typeof input.reason === 'string' ? input.reason : 'not_found';
    getFailures().set(variantId, reason);
    return { ok: true };
  },

  async clearFailures(_input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    getFailures().clear();
    return { ok: true };
  },

  async readCalls(_input: Record<string, Plain>, _ctx: PluginContext): Promise<Plain> {
    return { calls: inventoryCalls() };
  },

  async restock(input: Record<string, Plain>, ctx: PluginContext): Promise<Plain> {
    const variantId = typeof input.variant_id === 'string' ? input.variant_id : '';
    const locationId = typeof input.location_id === 'string' ? input.location_id : '';
    const quantity = typeof input.quantity === 'number' ? input.quantity : 0;
    const ref = typeof input.ref === 'string' ? input.ref : '';
    const reason = typeof input.reason === 'string' ? input.reason : 'return';
    getCalls().push({
      variant_id: variantId,
      location_id: locationId,
      quantity,
      ref,
      reason,
    });

    const existing = await ctx.sdk.data.list({ table: 'stub_restocks', where: { ref }, limit: 1 });
    if (existing.items.length > 0) {
      return { restocked: true, replayed: true };
    }

    const failure = getFailures().get(variantId);
    if (failure === 'not_managed') {
      return { restocked: false, replayed: false, reason: 'not_managed' };
    }
    if (failure === 'not_found') {
      throw fail('not_found', `location or level missing for ${variantId}`, {
        variant_id: variantId,
        location_id: locationId,
      });
    }

    await ctx.sdk.data.insert({
      table: 'stub_restocks',
      row: { ref, payload: { variant_id: variantId, location_id: locationId, quantity, reason } },
    });
    return { restocked: true, replayed: false };
  },
};
