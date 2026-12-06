// A test-only plugin. It makes one service call on behalf of a race test, so the test can move time with a `now`
// input and take stock for another cart without waiting on a clock. A service error is answered with status 200 and
// `{ error: code }`, so the test sees the code the service raised.
import type { Handlers, Plain, PluginModule } from '#sdk';

const ALLOWED = new Set(['inventory:sweep_expired', 'inventory:reserve', 'orders:reconcile_checkouts']);

const isRecord = (value: unknown): value is Record<string, Plain> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export default {
  async activate() {},
  async dispose() {},
} satisfies PluginModule;

export const handlers: Handlers = {
  async callService(request, ctx) {
    const body = request.body;
    if (!isRecord(body)) return { status: 400, body: { error: 'bad_input' } };
    const { plugin, service, input } = body;
    if (typeof plugin !== 'string' || typeof service !== 'string' || !ALLOWED.has(`${plugin}:${service}`)) {
      return { status: 403, body: { error: 'forbidden' } };
    }
    try {
      const result = await ctx.sdk.plugins.call({ plugin, service, input: isRecord(input) ? input : {} });
      return { status: 200, body: { result } };
    } catch (error) {
      const code = isRecord(error) && typeof error.code === 'string' ? error.code : 'internal_error';
      return { status: 200, body: { error: code } };
    }
  },
};
