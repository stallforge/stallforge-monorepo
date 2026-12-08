import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PluginContext } from '#sdk';
import { handlers } from '../src/index.ts';
import {
  cartExists,
  type Host,
  putStoreLine,
  seedShipping,
  seedVariant,
  storeCart,
  usAddress,
  withCommerce,
} from './support/commerce.ts';

const DAY = 86_400_000;
const daysAhead = (days: number) => new Date(Date.now() + days * DAY).toISOString();

async function runHousekeeping(host: Host, at: string): Promise<{ deleted: number; capped: boolean }> {
  return (await host.callHandler('cart', 'onHousekeepingRun', { at })) as { deleted: number; capped: boolean };
}

async function anonymousCartWithChildren(host: Host) {
  const a = await seedVariant(host, 'HK-A', '100');
  const b = await seedVariant(host, 'HK-B', '200');
  const cart = await storeCart(host);
  await putStoreLine(host, cart, a.variantId, 1);
  await putStoreLine(host, cart, b.variantId, 2);
  await host.callHandler('cart', 'setAdjustments', {
    cart_id: cart.cartId,
    source: 'promotion',
    adjustments: [{ kind: 'discount', label: 'Fake ten off', rule: { type: 'percentage', bps: 1000 } }],
  });
  return cart;
}

describe('housekeeping of anonymous carts', () => {
  test('deletes an untouched anonymous cart past the retention and keeps customer carts', async () => {
    await withCommerce(async (host) => {
      const stale = await anonymousCartWithChildren(host);
      const guest = await storeCart(host);
      const owned = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cus_fake_hk',
        guest_cart_token: guest.token,
      })) as { cart_id: string };

      const at = daysAhead(40);
      const first = await runHousekeeping(host, at);
      assert.equal(first.deleted, 2, 'the stale cart and the emptied guest cart');
      assert.equal(await cartExists(host, stale.cartId), false);
      assert.equal(await cartExists(host, guest.cartId), false);
      assert.equal(await cartExists(host, owned.cart_id), true);

      assert.deepEqual(await runHousekeeping(host, at), { deleted: 0, capped: false });
    });
  });

  test('a longer retention setting keeps a 40 day old cart', async () => {
    await withCommerce(async (host) => {
      const cart = await anonymousCartWithChildren(host);
      host.setSetting('cart', 'anonymous_cart_days', 60);
      assert.deepEqual(await runHousekeeping(host, daysAhead(40)), { deleted: 0, capped: false });
      assert.equal(await cartExists(host, cart.cartId), true);
      assert.equal((await runHousekeeping(host, daysAhead(61))).deleted, 1);
    });
  });

  test('the housekeeping event reaches the handler and leaves fresh carts alone', async () => {
    await withCommerce(async (host) => {
      const cart = await anonymousCartWithChildren(host);
      // The testkit host delivers external events at runtime; its published type omits the method.
      const emitter = host as Host & { emitExternal(name: string, payload: unknown): Promise<unknown> };
      const delivered = await emitter.emitExternal('housekeeping.run', { at: new Date().toISOString() });
      assert.deepEqual(delivered, { delivered: 1 });
      assert.equal(await cartExists(host, cart.cartId), true);
    });
  });

  test('housekeeping deletes every stale anonymous cart past ten pages', async () => {
    await withCommerce(async (host) => {
      const adapter = host as Host & {
        host: {
          store: {
            execute(
              scope: { tenant: string; store: string },
              plugin: string,
              op: string,
              input: Record<string, unknown>,
            ): unknown;
          };
        };
      };
      const scope = { tenant: 'tenant-test', store: 'store-test' };
      const past = new Date(Date.now() - 40 * DAY).toISOString();
      for (let i = 0; i < 1100; i += 1) {
        adapter.host.store.execute(scope, 'cart', 'insert', {
          table: 'carts',
          row: {
            currency: 'USD',
            country: 'US',
            region: null,
            email: null,
            customer_id: null,
            shipping_option_id: null,
            shipping_address: null,
            billing_address: null,
            last_touched_at: past,
          },
        });
      }
      const result = await runHousekeeping(host, daysAhead(0));
      assert.equal(result.deleted, 1100);
      assert.equal(result.capped, false);
    });
  });

  test('every mutating cart handler refreshes the stamp, so an edited cart is kept', async () => {
    await withCommerce(async (host) => {
      const optionId = await seedShipping(host);
      const a = await seedVariant(host, 'HK-EDIT-A', '100', { requires_shipping: true });
      const b = await seedVariant(host, 'HK-EDIT-B', '100', { requires_shipping: true });
      const make = async () => {
        const created = await host.callRoute('cart', {
          method: 'POST',
          path: '/carts',
          params: {},
          query: {},
          headers: {},
          body: { currency: 'USD', country: 'US' },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        return String((created.body as { id: string }).id);
      };
      const call = async (cartId: string, method: string, path: string, body: unknown, params = {}) => {
        const answer = await host.callRoute('cart', {
          method,
          path,
          params: { id: cartId, ...params },
          query: {},
          headers: {},
          body,
        });
        assert.ok(answer.status === 200 || answer.status === 201, JSON.stringify(answer.body));
      };
      const withAddress = async () => {
        const id = await make();
        await call(id, 'PUT', `/carts/${id}/addresses`, { shipping_address: usAddress, billing_address: usAddress });
        await call(id, 'POST', `/carts/${id}/lines`, { variant_id: a.variantId, quantity: 1 });
        return id;
      };

      const control = await withAddress();
      const edits: Array<[string, (id: string) => Promise<void>]> = [
        ['addLine', (id) => call(id, 'POST', `/carts/${id}/lines`, { variant_id: b.variantId, quantity: 1 })],
        [
          'putLine',
          (id) => call(id, 'PUT', `/carts/${id}/lines/${a.variantId}`, { quantity: 2 }, { variant_id: a.variantId }),
        ],
        [
          'deleteLine',
          (id) => call(id, 'DELETE', `/carts/${id}/lines/${a.variantId}`, null, { variant_id: a.variantId }),
        ],
        ['putAddresses', (id) => call(id, 'PUT', `/carts/${id}/addresses`, { email: 'buyer@example.com' })],
        ['putShipping', (id) => call(id, 'PUT', `/carts/${id}/shipping`, { option_id: optionId })],
        [
          'setAdjustments',
          async (id) => {
            await host.callHandler('cart', 'setAdjustments', { cart_id: id, source: 'manual', adjustments: [] });
          },
        ],
      ];
      const ids = new Map<string, string>();
      for (const [name] of edits) ids.set(name, await withAddress());

      const beforeEdits = Date.now();
      await sleep(20);
      for (const [name, edit] of edits) await edit(String(ids.get(name)));

      const cutoff = beforeEdits + 1;
      const result = await runHousekeeping(host, new Date(cutoff + 30 * DAY).toISOString());
      assert.equal(result.deleted, 1);
      assert.equal(await cartExists(host, control), false);
      for (const [name] of edits) {
        assert.equal(await cartExists(host, String(ids.get(name))), true, `${name} must refresh the stamp`);
      }
    });
  });
});

describe('housekeeping deletes children before the cart', () => {
  test('lines and adjustments go first, a missing child is ignored and customer carts are skipped', async () => {
    const log: string[] = [];
    const rows: Record<string, Array<Record<string, unknown>>> = {
      carts: [
        { id: 'c_anon', version: 3, customer_id: null, last_touched_at: '2026-01-01T00:00:00.000Z' },
        { id: 'c_owned', version: 1, customer_id: 'cus_fake', last_touched_at: '2026-01-01T00:00:00.000Z' },
      ],
      cart_lines: [
        { id: 'l1', cart_id: 'c_anon' },
        { id: 'l_gone', cart_id: 'c_anon' },
      ],
      cart_adjustments: [{ id: 'a1', cart_id: 'c_anon' }],
    };
    const ctx = {
      sdk: {
        settings: { get: async () => 30 },
        data: {
          list: async (input: { table: string; where: Record<string, unknown> }) => {
            const cartId = input.where.cart_id;
            let items = rows[input.table].filter((row) => cartId === undefined || row.cart_id === cartId);
            if (input.table === 'carts' && 'customer_id' in input.where) {
              items = items.filter((row) => row.customer_id === input.where.customer_id);
            }
            return { items, next_cursor: null };
          },
          delete: async (input: { table: string; id: string; expected_version?: number }) => {
            log.push(
              `${input.table}:${input.id}${input.expected_version === undefined ? '' : `@${input.expected_version}`}`,
            );
            if (input.id === 'l_gone') throw Object.assign(new Error('gone'), { code: 'not_found' });
            rows[input.table] = rows[input.table].filter((row) => row.id !== input.id);
            return { deleted: true };
          },
        },
      },
    } as unknown as PluginContext;

    const result = await handlers.onHousekeepingRun({ at: '2026-03-01T00:00:00.000Z' }, ctx);
    assert.deepEqual(result, { deleted: 1, capped: false });
    assert.deepEqual(log, ['cart_lines:l1', 'cart_lines:l_gone', 'cart_adjustments:a1', 'carts:c_anon@3']);
  });
});
