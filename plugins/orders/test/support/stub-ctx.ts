// A stubbed context for the checkout attempt, undo and provider events unit tests: the in-memory orders SDK
// plus a scripted payment provider `p` behind the payment slot, a scripted inventory and a fixed cart.
// The provider is a recorded fake: the code under test only sees the slot answers the contract allows.
import { readFileSync } from 'node:fs';
import type { CheckoutSdk } from '../../src/types.ts';
import { memorySdk } from './memory-sdk.ts';

const manifest = JSON.parse(readFileSync(new URL('../../plugin.json', import.meta.url), 'utf8'));
const coded = (code: string, message: string, details: Record<string, unknown> | null = null) =>
  Object.assign(new Error(message), { code, details });

const SERIES = [
  { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
  { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' as const },
];

type Input = Record<string, unknown>;
type HoldState = 'held' | 'released' | 'committed';

export function stubCtx(options: { settings?: Record<string, string | number | boolean>; total?: string } = {}) {
  const total = options.total ?? '1000';
  const provider = {
    voidSupported: true,
    status: 'created',
    amount: '0',
    currency: 'USD',
    captured: '0',
    /** The next authorize answer; null answers authorized. */
    authorizeAnswer: null as null | { status: string; code: string | null; redirect_url: string | null },
    /** handler -> error code, thrown once */
    failNext: new Map<string, string>(),
    refunds: new Map<string, string>(),
    beforeAuthorize: null as null | (() => Promise<void>),
  };
  const once = (handler: string) => {
    const planned = provider.failNext.get(handler);
    if (planned === undefined) return;
    provider.failNext.delete(handler);
    throw coded(planned, `scripted ${handler} failure`);
  };
  const handlers = {
    createSession(input: Input) {
      once('createSession');
      provider.amount = String(input.amount);
      provider.currency = String(input.currency);
      provider.status = 'created';
      return { session_id: 'ps_1', status: 'created', client: { key_id: 'pk_test_fake' } };
    },
    async authorize(_input: Input) {
      once('authorize');
      await provider.beforeAuthorize?.();
      const answer = provider.authorizeAnswer ?? { status: 'authorized', code: null, redirect_url: null };
      if (answer.status === 'authorized' || answer.status === 'captured') provider.status = answer.status;
      return answer;
    },
    getStatus(_input: Input) {
      once('getStatus');
      return {
        session_id: 'ps_1',
        order_id: 'att-1:0',
        status: provider.status,
        amount: provider.amount,
        currency: provider.currency,
        captured: provider.captured,
      };
    },
    voidPayment(_input: Input) {
      once('voidPayment');
      if (!provider.voidSupported || provider.status === 'captured') {
        throw coded('not_supported', 'this provider cannot void the payment');
      }
      provider.status = 'canceled';
      return { status: 'canceled' };
    },
    capture(input: Input) {
      once('capture');
      provider.status = 'captured';
      provider.captured = typeof input.amount === 'string' ? input.amount : provider.amount;
      return { status: 'captured', captured: provider.captured };
    },
    refund(input: Input) {
      once('refund');
      const key = String(input.refund_key);
      if (!provider.refunds.has(key)) provider.refunds.set(key, String(input.amount));
      provider.status = 'refunded';
      return { status: 'refunded', refunded: provider.refunds.get(key) ?? '0' };
    },
  };

  const holds = new Map<string, HoldState>();
  const stock = {
    holds,
    reserveConflict: false,
    reserves: [] as string[],
    /** The sweep released this hold. */
    expire(id: string) {
      if (holds.get(id) === 'held') holds.set(id, 'released');
    },
  };
  const services = {
    inventory: {
      reserve(input: Input) {
        const id = String(input.attempt_id);
        stock.reserves.push(id);
        const known = holds.get(id);
        if (known !== undefined) return { attempt_id: id, state: known, expires_at: null, lines: [] };
        if (stock.reserveConflict) throw coded('conflict', 'not enough stock for variant v1', { variant_id: 'v1' });
        holds.set(id, 'held');
        return { attempt_id: id, state: 'held', expires_at: '2030-01-01T00:15:00.000Z', lines: [] };
      },
      extend_hold(input: Input) {
        const id = String(input.attempt_id);
        const known = holds.get(id);
        if (known === undefined) throw coded('not_found', `no reservation for attempt ${id}`);
        const held = known === 'held';
        return {
          attempt_id: id,
          kind: input.kind,
          extended: held ? 1 : 0,
          skipped: held ? 0 : 1,
          expires_at: held ? '2030-01-01T00:30:00.000Z' : null,
        };
      },
      release(input: Input) {
        const id = String(input.attempt_id);
        if (holds.get(id) === 'held') holds.set(id, 'released');
        return { attempt_id: id, state: holds.get(id) ?? 'none', expires_at: null, lines: [] };
      },
      commit(input: Input) {
        const id = String(input.attempt_id);
        if (holds.get(id) === 'released') throw coded('conflict', 'the hold was released before it was committed');
        if (holds.get(id) === 'held') holds.set(id, 'committed');
        return { attempt_id: id, state: holds.get(id) ?? 'none', expires_at: null, lines: [] };
      },
    },
    cart: {
      snapshot(_input: Input) {
        return {
          currency: 'USD',
          ship_to: { country: 'US' },
          subtotal: total,
          shipping: '0',
          tax: '0',
          total,
          email: 'buyer@example.test',
          lines: [
            {
              variant_id: 'v1',
              title: 'Test product',
              sku: 'SKU-1',
              quantity: 1,
              unit_price: total,
              line_total: total,
              tax_class: 'standard',
              tax_lines: [],
            },
          ],
        };
      },
    },
  };

  const h = memorySdk({
    plugin: 'orders',
    manifests: [manifest],
    settings: { capture_mode: 'manual', ...options.settings },
    seriesDefs: SERIES,
    slots: { p: handlers },
    services,
  });
  const claimed = new Set<string>();
  const sdk: CheckoutSdk = Object.assign(h.sdk, {
    inbound: {
      async once(input: { event_id: string }) {
        const first = !claimed.has(input.event_id);
        claimed.add(input.event_id);
        return { first };
      },
    },
  });
  const slotCalls = (handler: string) => h.calls.filter((call) => call.kind === 'slot' && call.name === handler);
  const rows = async (table: string) => (await sdk.data.list({ table, where: {}, limit: 200 })).items;
  return { ...h, sdk, provider, stock, claimed, slotCalls, rows };
}

export type Stub = ReturnType<typeof stubCtx>;
