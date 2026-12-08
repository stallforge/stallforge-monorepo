import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { makePluginDir } from '#sdk/testkit';
import { putStoreLine, seedVariant, storeCart, usAddress } from './support/commerce.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const cartDir = path.resolve(here, '..');
const pluginsRoot = path.resolve(here, '../..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const deps = ['catalog', 'pricing', 'customers', 'shipping-manual'] as const;

function makeTaxSpyDir(): string {
  return makePluginDir({
    manifest: {
      manifest_version: 0,
      name: 'tax-spy',
      version: '0.1.0',
      license: 'Apache-2.0',
      type: 'tax',
      sdk: '^0.4.0',
      entry: 'index.mjs',
      capabilities: ['data:own'],
      tables: [{ name: 'seen', columns: [{ name: 'payload', type: 'json' }] }],
      slots: [{ slot: 'tax', mode: 'exclusive', scope_value: 'main' }],
    },
    files: {
      'index.mjs': [
        'export default { async activate() {}, async dispose() {} };',
        'export const handlers = {',
        '  async calculate(input, ctx) {',
        "    await ctx.sdk.data.insert({ table: 'seen', row: { payload: input } });",
        '    return {',
        "      lines: input.lines.map((line) => ({ line_id: line.line_id, tax: '0', rate_bps: 0, name: 'spy' })),",
        "      shipping_tax: '0',",
        "      total_tax: '0',",
        '    };',
        '  },',
        '  async record() { return { recorded: true }; },',
        '  async seen(_input, ctx) {',
        "    return { items: (await ctx.sdk.data.list({ table: 'seen', limit: 50 })).items.map((row) => row.payload) };",
        '  },',
        '};',
      ].join('\n'),
    },
  });
}

async function withSpyHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  const spyDir = makeTaxSpyDir();
  try {
    for (const name of deps) {
      const loaded = await host.load(path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const spy = await host.load(spyDir);
    assert.equal(spy.state, 'active', spy.errors.join('; '));
    const cart = await host.load(cartDir);
    assert.equal(cart.state, 'active', cart.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

async function putAddresses(host: Host, cartId: string, token: string) {
  const answer = await host.callRoute('cart', {
    method: 'PUT',
    path: `/store/carts/${cartId}/addresses`,
    params: { id: cartId },
    query: {},
    headers: { 'x-cart-token': token },
    body: {
      email: 'buyer@example.com',
      shipping_address: usAddress,
      billing_address: usAddress,
    },
  });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

async function lastTaxInput(host: Host): Promise<Record<string, unknown>> {
  const seen = (await host.callHandler('tax-spy', 'seen', {})) as { items: Array<Record<string, unknown>> };
  assert.ok(seen.items.length > 0, 'expected at least one tax calculate call');
  return seen.items[seen.items.length - 1];
}

describe('tax customer context', () => {
  test('guest cart sends no customer key to tax', async () => {
    await withSpyHost(async (host) => {
      const variant = await seedVariant(host, 'TX-GUEST', '1000');
      const cart = await storeCart(host);
      await putStoreLine(host, cart, variant.variantId, 1);
      await putAddresses(host, cart.cartId, cart.token);
      await host.callHandler('cart', 'snapshot', { cart_id: cart.cartId });
      const input = await lastTaxInput(host);
      assert.equal(Object.hasOwn(input, 'customer'), false);
    });
  });

  test('customer cart sends sorted de-duplicated group ids', async () => {
    await withSpyHost(async (host) => {
      const variant = await seedVariant(host, 'TX-CUST', '1000');
      const guest = await storeCart(host);
      await putStoreLine(host, guest, variant.variantId, 1);
      await putAddresses(host, guest.cartId, guest.token);
      const merged = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cust_1',
        guest_cart_token: guest.token,
      })) as { cart_id: string };
      const groups = await host.callHandler('cart', 'setCustomerGroups', {
        customer_id: 'cust_1',
        group_ids: ['g2', 'g1', 'g1'],
      });
      assert.deepEqual(groups, { customer_id: 'cust_1', group_ids: ['g1', 'g2'] });
      await host.callHandler('cart', 'snapshot', { cart_id: merged.cart_id });
      const input = await lastTaxInput(host);
      assert.deepEqual(input.customer, { customer_id: 'cust_1', group_ids: ['g1', 'g2'] });
    });
  });

  test('repeat set is a no-op and empty list clears groups while keeping customer', async () => {
    await withSpyHost(async (host) => {
      const variant = await seedVariant(host, 'TX-CLR', '1000');
      const guest = await storeCart(host);
      await putStoreLine(host, guest, variant.variantId, 1);
      await putAddresses(host, guest.cartId, guest.token);
      const merged = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cust_1',
        guest_cart_token: guest.token,
      })) as { cart_id: string };
      const first = await host.callHandler('cart', 'setCustomerGroups', {
        customer_id: 'cust_1',
        group_ids: ['g1'],
      });
      const second = await host.callHandler('cart', 'setCustomerGroups', {
        customer_id: 'cust_1',
        group_ids: ['g1'],
      });
      assert.deepEqual(first, { customer_id: 'cust_1', group_ids: ['g1'] });
      assert.deepEqual(second, { customer_id: 'cust_1', group_ids: ['g1'] });
      await host.callHandler('cart', 'snapshot', { cart_id: merged.cart_id });
      assert.deepEqual((await lastTaxInput(host)).customer, {
        customer_id: 'cust_1',
        group_ids: ['g1'],
      });
      await host.callHandler('cart', 'setCustomerGroups', { customer_id: 'cust_1', group_ids: [] });
      await host.callHandler('cart', 'snapshot', { cart_id: merged.cart_id });
      assert.deepEqual((await lastTaxInput(host)).customer, {
        customer_id: 'cust_1',
        group_ids: [],
      });
    });
  });

  test('invalid group lists fail with bad_input and leave the prior list', async () => {
    await withSpyHost(async (host) => {
      const variant = await seedVariant(host, 'TX-BAD', '1000');
      const guest = await storeCart(host);
      await putStoreLine(host, guest, variant.variantId, 1);
      await putAddresses(host, guest.cartId, guest.token);
      const merged = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cust_1',
        guest_cart_token: guest.token,
      })) as { cart_id: string };
      await host.callHandler('cart', 'setCustomerGroups', {
        customer_id: 'cust_1',
        group_ids: ['keep'],
      });
      const fiftyOne = Array.from({ length: 51 }, (_, i) => `g${i}`);
      for (const bad of [fiftyOne, [1], [''], 'g1'] as unknown[]) {
        await assert.rejects(
          host.callHandler('cart', 'setCustomerGroups', { customer_id: 'cust_1', group_ids: bad }),
          (error: { code?: string }) => error.code === 'bad_input',
        );
      }
      await host.callHandler('cart', 'snapshot', { cart_id: merged.cart_id });
      assert.deepEqual((await lastTaxInput(host)).customer, {
        customer_id: 'cust_1',
        group_ids: ['keep'],
      });
    });
  });
});
