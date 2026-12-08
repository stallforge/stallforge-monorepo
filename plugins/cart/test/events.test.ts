import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { putStoreLine, rejectsWith, seedVariant, storeCart, usAddress, withCommerce } from './support/commerce.ts';

type Host = Parameters<Parameters<typeof withCommerce>[0]>[0];

type CartUpdatedPayload = {
  cart_id: string;
  change: string;
  has_email: boolean;
  customer_id?: string;
};

type Emitted = { name: string; payload: CartUpdatedPayload };

async function cartUpdated(host: Host): Promise<Emitted[]> {
  return (await host.emitted()).filter((event) => event.name === 'cart.updated') as Emitted[];
}

async function putAddresses(host: Host, cart: { cartId: string; token: string }, body: Record<string, unknown>) {
  return host.callRoute('cart', {
    method: 'PUT',
    path: `/store/carts/${cart.cartId}/addresses`,
    params: { id: cart.cartId },
    query: {},
    headers: { 'x-cart-token': cart.token },
    body,
  });
}

describe('cart.updated', () => {
  test('each successful mutating handler emits once with the right change and never an email', async () => {
    await withCommerce(async (host) => {
      const variant = await seedVariant(host, 'EV-1', '1000');
      const before = (await cartUpdated(host)).length;
      const cart = await storeCart(host);
      assert.equal((await cartUpdated(host)).length, before + 1);
      assert.equal((await cartUpdated(host)).at(-1)?.payload.change, 'created');

      await putStoreLine(host, cart, variant.variantId, 1);
      assert.equal((await cartUpdated(host)).at(-1)?.payload.change, 'lines');

      const email = 'Buyer@Example.COM';
      const addressed = await putAddresses(host, cart, {
        email,
        shipping_address: usAddress,
        billing_address: usAddress,
      });
      assert.equal(addressed.status, 200, JSON.stringify(addressed.body));
      assert.equal((await cartUpdated(host)).at(-1)?.payload.change, 'addresses');
      assert.equal((await cartUpdated(host)).at(-1)?.payload.has_email, true);

      const contactOnly = await putAddresses(host, cart, { email: 'other@example.com' });
      assert.equal(contactOnly.status, 200);
      assert.equal((await cartUpdated(host)).at(-1)?.payload.change, 'contact');

      for (const event of await cartUpdated(host)) {
        assert.equal(JSON.stringify(event.payload).includes(email.toLowerCase()), false);
        assert.equal(JSON.stringify(event.payload).includes(email), false);
        assert.equal(Object.hasOwn(event.payload as object, 'email'), false);
      }
    });
  });

  test('a failed request emits nothing', async () => {
    await withCommerce(async (host) => {
      const cart = await storeCart(host);
      const before = (await cartUpdated(host)).length;
      const bad = await putAddresses(host, cart, { email: 'not-an-email' });
      assert.equal(bad.status, 400);
      assert.equal((await cartUpdated(host)).length, before);
    });
  });

  test('a store address route emits exactly one event', async () => {
    await withCommerce(async (host) => {
      const cart = await storeCart(host);
      const before = (await cartUpdated(host)).length;
      const answer = await putAddresses(host, cart, {
        email: 'one@example.com',
        billing_address: usAddress,
      });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
      assert.equal((await cartUpdated(host)).length, before + 1);
    });
  });

  test('email null clears contact and has_email becomes false', async () => {
    await withCommerce(async (host) => {
      const cart = await storeCart(host);
      await putAddresses(host, cart, { email: 'clear@example.com', billing_address: usAddress });
      const cleared = await putAddresses(host, cart, { email: null });
      assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
      const last = (await cartUpdated(host)).at(-1);
      assert.equal(last?.payload.change, 'contact');
      assert.equal(last?.payload.has_email, false);
    });
  });
});

describe('get_cart_contact', () => {
  test('returns normalized email, counts and last touch; unknown cart is not_found', async () => {
    await withCommerce(async (host) => {
      const variant = await seedVariant(host, 'EV-2', '500');
      const cart = await storeCart(host);
      await putStoreLine(host, cart, variant.variantId, 2);
      await putAddresses(host, cart, { email: 'MiXed@Example.COM', billing_address: usAddress });
      const contact = (await host.callHandler('cart', 'getCartContact', { cart_id: cart.cartId })) as {
        cart_id: string;
        email: string | null;
        customer_id: string | null;
        currency: string;
        line_count: number;
        last_touched_at: string | null;
      };
      assert.equal(contact.cart_id, cart.cartId);
      assert.equal(contact.email, 'mixed@example.com');
      assert.equal(contact.customer_id, null);
      assert.equal(contact.currency, 'USD');
      assert.equal(contact.line_count, 1);
      assert.equal(typeof contact.last_touched_at, 'string');
      await rejectsWith(host.callHandler('cart', 'getCartContact', { cart_id: 'missing' }), 'not_found');
    });
  });
});
