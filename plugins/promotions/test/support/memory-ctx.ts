// Promotions on the contract reference store with stand-in cart and catalog services. Every data call and
// service call yields first, so concurrent applies interleave the way separate requests would. The testkit
// host counts nested call depth across all in-flight calls, which caps how many cart-calling applies can
// run at once there; this context has no such cap.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReferenceStore } from '#contracts/src/data-api/reference-store.mjs';
import type { Plain, PluginContext } from '#sdk';
import { handlers } from '../../src/index.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../plugin.json'), 'utf8')) as {
  tables: unknown[];
  settings: Array<{ key: string; default?: string }>;
};
const SCOPE = { tenant: 't1', store: 's1' };

export type CartSummary = {
  subtotal: string;
  currency: string;
  customer_id: string | null;
  requires_shipping: boolean;
  lines: Array<{ variant_id: string; product_id: string; quantity: number; gross: string }>;
};

const coded = (code: string, message: string) => Object.assign(new Error(message), { code });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

export function memoryPromotions(options: { carts: Record<string, CartSummary>; failSetAdjustments?: boolean }) {
  const store = createReferenceStore();
  store.declare('promotions', manifest.tables);
  const adjustments = new Map<string, unknown[]>();
  const audit: Array<{ action: string; target?: string }> = [];

  const exec = async (op: string, input: unknown) => {
    await tick();
    return store.execute(SCOPE, 'promotions', op, input);
  };
  const services: Record<string, Record<string, (input: Record<string, unknown>) => unknown>> = {
    cart: {
      subtotal: (input) => {
        const cart = options.carts[String(input.cart_id)];
        if (!cart) throw coded('not_found', 'cart not found');
        return structuredClone(cart);
      },
      set_adjustments: (input) => {
        if (options.failSetAdjustments) throw coded('unavailable', 'the cart is down');
        adjustments.set(String(input.cart_id), structuredClone(input.adjustments as unknown[]));
        return { cart_id: input.cart_id, source: input.source, adjustments: [] };
      },
    },
    catalog: { match_products: () => ({ product_ids: [] }) },
  };

  const ctx = {
    sdk: {
      data: Object.fromEntries(
        ['get', 'list', 'insert', 'insert_if_absent', 'update', 'delete', 'batch', 'adjust'].map((op) => [
          op,
          (input: unknown) => exec(op, input),
        ]),
      ),
      settings: {
        get: async (key: string) => manifest.settings.find((item) => item.key === key)?.default ?? null,
      },
      audit: {
        record: async (input: { action: string; target?: string }) => {
          audit.push(input);
          return { recorded: true };
        },
      },
      plugins: {
        call: async (input: { plugin: string; service: string; input: Record<string, unknown> }) => {
          await tick();
          const handler = services[input.plugin]?.[input.service];
          if (!handler) throw coded('not_found', `no service ${input.plugin}.${input.service}`);
          return handler(structuredClone(input.input));
        },
      },
    },
  } as unknown as PluginContext;

  return {
    ctx,
    adjustments,
    audit,
    count: (table: string) => store.rowCount(SCOPE, 'promotions', table),
    call: (handler: keyof typeof handlers, input: Record<string, Plain>) => handlers[handler](input, ctx),
    async createCode(body: Record<string, Plain>) {
      const answer = (await handlers.createCode({ body }, ctx)) as { body: { id: string } };
      return answer.body.id;
    },
    async code(id: string) {
      return ((await handlers.getCode({ params: { id } }, ctx)) as { body: Record<string, unknown> }).body;
    },
  };
}

export function summary(customerId: string | null = null): CartSummary {
  return {
    subtotal: '1000',
    currency: 'USD',
    customer_id: customerId,
    requires_shipping: false,
    lines: [{ variant_id: 'v_fake', product_id: 'p_fake', quantity: 1, gross: '1000' }],
  };
}
