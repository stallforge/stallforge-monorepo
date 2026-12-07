import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cartLines, putStoreLine, rejectsWith, seedVariant, storeCart, withCommerce } from './support/commerce.ts';

describe('authorize_cart', () => {
  test('returns the cart identity for the right token and refuses a wrong or missing one', async () => {
    await withCommerce(async (host) => {
      const cart = await storeCart(host);
      const ok = await host.callHandler('cart', 'authorizeCart', { cart_id: cart.cartId, token: cart.token });
      assert.deepEqual(ok, { cart_id: cart.cartId, currency: 'USD', customer_id: null });
      await rejectsWith(
        host.callHandler('cart', 'authorizeCart', { cart_id: cart.cartId, token: 'wrong' }),
        'forbidden',
      );
      await rejectsWith(host.callHandler('cart', 'authorizeCart', { cart_id: cart.cartId }), 'forbidden');
      await rejectsWith(
        host.callHandler('cart', 'authorizeCart', { cart_id: cart.cartId, token: cart.token, extra: 1 }),
        'bad_input',
      );
    });
  });
});

describe('subtotal', () => {
  test('keeps subtotal and currency and adds customer, shipping and line detail', async () => {
    await withCommerce(async (host) => {
      const shirt = await seedVariant(host, 'SV-SHIRT', '1500', { requires_shipping: true });
      const ebook = await seedVariant(host, 'SV-EBOOK', '700');
      const cart = await storeCart(host);
      await putStoreLine(host, cart, shirt.variantId, 2);
      await putStoreLine(host, cart, ebook.variantId, 1);
      const answer = (await host.callHandler('cart', 'subtotal', { cart_id: cart.cartId })) as {
        subtotal: string;
        currency: string;
        customer_id: string | null;
        requires_shipping: boolean;
        lines: Array<{ variant_id: string; product_id: string; quantity: number; gross: string }>;
      };
      assert.equal(answer.subtotal, '3700');
      assert.equal(answer.currency, 'USD');
      assert.equal(answer.customer_id, null);
      assert.equal(answer.requires_shipping, true);
      const byVariant = new Map(answer.lines.map((line) => [line.variant_id, line]));
      assert.deepEqual(byVariant.get(shirt.variantId), {
        variant_id: shirt.variantId,
        product_id: shirt.productId,
        quantity: 2,
        gross: '3000',
      });
      assert.deepEqual(byVariant.get(ebook.variantId), {
        variant_id: ebook.variantId,
        product_id: ebook.productId,
        quantity: 1,
        gross: '700',
      });
    });
  });
});

describe('merge_cart', () => {
  test('adds quantities into an existing customer cart, caps them, inserts new variants and empties the guest', async () => {
    await withCommerce(async (host) => {
      const a = await seedVariant(host, 'MG-A', '100');
      const b = await seedVariant(host, 'MG-B', '200');
      const owner = await storeCart(host);
      await putStoreLine(host, owner, a.variantId, 99_999);
      const made = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: owner.cartId,
        customer_id: 'cus_fake_1',
        guest_cart_token: owner.token,
      })) as { cart_id: string };
      const customerCartId = made.cart_id;

      const guest = await storeCart(host);
      await putStoreLine(host, guest, a.variantId, 5);
      await putStoreLine(host, guest, b.variantId, 3);
      const merged = await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cus_fake_1',
        customer_cart_id: customerCartId,
        guest_cart_token: guest.token,
      });
      assert.deepEqual(merged, { cart_id: customerCartId, merged_count: 2 });
      const expected = [
        { variant_id: a.variantId, quantity: 100_000 },
        { variant_id: b.variantId, quantity: 3 },
      ].sort((x, y) => x.variant_id.localeCompare(y.variant_id));
      assert.deepEqual(await cartLines(host, customerCartId), expected);
      assert.deepEqual(await cartLines(host, guest.cartId), []);
    });
  });

  test('creates the customer cart from the guest when none is given and keeps the guest token working', async () => {
    await withCommerce(async (host) => {
      const a = await seedVariant(host, 'MG-NEW', '100', { currency: 'EUR' });
      const guest = await storeCart(host, 'EUR');
      await putStoreLine(host, guest, a.variantId, 4);
      const merged = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cus_fake_2',
        guest_cart_token: guest.token,
      })) as { cart_id: string; merged_count: number };
      assert.notEqual(merged.cart_id, guest.cartId);
      assert.equal(merged.merged_count, 1);
      assert.deepEqual(await cartLines(host, merged.cart_id), [{ variant_id: a.variantId, quantity: 4 }]);
      assert.deepEqual(await cartLines(host, guest.cartId), []);
      const identity = await host.callHandler('cart', 'authorizeCart', { cart_id: merged.cart_id, token: guest.token });
      assert.deepEqual(identity, { cart_id: merged.cart_id, currency: 'EUR', customer_id: 'cus_fake_2' });
    });
  });

  test('a second merge of the same guest cart returns the same cart and merges nothing', async () => {
    await withCommerce(async (host) => {
      const a = await seedVariant(host, 'MG-TWICE', '100');
      const guest = await storeCart(host);
      await putStoreLine(host, guest, a.variantId, 1);
      const input = { guest_cart_id: guest.cartId, customer_id: 'cus_fake_3', guest_cart_token: guest.token };
      const first = (await host.callHandler('cart', 'mergeCart', input)) as { cart_id: string };
      const second = await host.callHandler('cart', 'mergeCart', input);
      assert.deepEqual(second, { cart_id: first.cart_id, merged_count: 0 });
    });
  });

  test('refuses a bad guest token, another customer and a different currency', async () => {
    await withCommerce(async (host) => {
      const guest = await storeCart(host);
      await rejectsWith(
        host.callHandler('cart', 'mergeCart', {
          guest_cart_id: guest.cartId,
          customer_id: 'cus_fake_4',
          guest_cart_token: 'wrong',
        }),
        'forbidden',
      );
      await rejectsWith(
        host.callHandler('cart', 'mergeCart', { guest_cart_id: guest.cartId, customer_id: 'cus_fake_4' }),
        'forbidden',
      );

      const claimed = await storeCart(host);
      await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: claimed.cartId,
        customer_id: 'cus_fake_5',
        guest_cart_token: claimed.token,
      });
      await rejectsWith(
        host.callHandler('cart', 'mergeCart', {
          guest_cart_id: claimed.cartId,
          customer_id: 'cus_fake_6',
          guest_cart_token: claimed.token,
        }),
        'forbidden',
      );

      const someone = await storeCart(host);
      const theirs = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: someone.cartId,
        customer_id: 'cus_fake_7',
        guest_cart_token: someone.token,
      })) as { cart_id: string };
      await rejectsWith(
        host.callHandler('cart', 'mergeCart', {
          guest_cart_id: guest.cartId,
          customer_id: 'cus_fake_4',
          customer_cart_id: theirs.cart_id,
          guest_cart_token: guest.token,
        }),
        'forbidden',
      );

      const euro = await storeCart(host, 'EUR');
      const euroCart = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: euro.cartId,
        customer_id: 'cus_fake_4',
        guest_cart_token: euro.token,
      })) as { cart_id: string };
      await rejectsWith(
        host.callHandler('cart', 'mergeCart', {
          guest_cart_id: guest.cartId,
          customer_id: 'cus_fake_4',
          customer_cart_id: euroCart.cart_id,
          guest_cart_token: guest.token,
        }),
        'conflict',
      );
    });
  });

  test('leaves guest lines that would push the customer cart past 100 lines', async () => {
    await withCommerce(async (host) => {
      const owner = await storeCart(host);
      const variants: string[] = [];
      for (let i = 0; i < 101; i += 1) {
        variants.push((await seedVariant(host, `CAP-${i}`, '100')).variantId);
      }
      for (const variantId of variants.slice(0, 100)) await putStoreLine(host, owner, variantId, 1);
      const customer = (await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: owner.cartId,
        customer_id: 'cus_fake_8',
        guest_cart_token: owner.token,
      })) as { cart_id: string; merged_count: number };
      assert.equal(customer.merged_count, 100);

      const guest = await storeCart(host);
      await putStoreLine(host, guest, variants[0], 2);
      await putStoreLine(host, guest, variants[100], 1);
      const merged = await host.callHandler('cart', 'mergeCart', {
        guest_cart_id: guest.cartId,
        customer_id: 'cus_fake_8',
        customer_cart_id: customer.cart_id,
        guest_cart_token: guest.token,
      });
      assert.deepEqual(merged, { cart_id: customer.cart_id, merged_count: 1 });
      assert.deepEqual(await cartLines(host, guest.cartId), [{ variant_id: variants[100], quantity: 1 }]);
      const customerLines = await cartLines(host, customer.cart_id);
      assert.equal(customerLines.length, 100);
      assert.equal(customerLines.find((line) => line.variant_id === variants[0])?.quantity, 3);
    });
  });
});
