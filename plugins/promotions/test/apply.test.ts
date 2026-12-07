import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  cartWith,
  createCode,
  customerCart,
  errorOf,
  getCode,
  type Host,
  rejectsWith,
  seedProduct,
  snapshot,
  storeCall,
  withPromotions,
} from './support/commerce.ts';

const apply = (host: Host, cartId: string, code: string) =>
  host.callHandler('promotions', 'applyCodeService', { cart_id: cartId, code });
const remove = (host: Host, cartId: string) => host.callHandler('promotions', 'removeCodeService', { cart_id: cartId });

async function shippingOption(host: Host): Promise<string> {
  const zone = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/zones',
    params: {},
    query: {},
    headers: {},
    body: { name: 'United States', countries: ['US'] },
  });
  assert.equal(zone.status, 201, JSON.stringify(zone.body));
  const option = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/options',
    params: {},
    query: {},
    headers: {},
    body: {
      zone_id: (zone.body as { id: string }).id,
      type: 'flat',
      label: 'US Flat',
      amount: '500',
      currency: 'USD',
      estimated_days: 3,
    },
  });
  assert.equal(option.status, 201, JSON.stringify(option.body));
  return (option.body as { id: string }).id;
}

describe('apply a code', () => {
  test('a percentage code puts one rule adjustment on the cart and the snapshot discount follows', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '2000');
      const cart = await cartWith(host, [[p.variantId, 2]]);
      await createCode(host, { code: 'SAVE10', type: 'percentage', value: '1000', label: 'Ten percent' });
      const answer = await apply(host, cart.cartId, ' save10 ');
      assert.deepEqual(answer, { code: 'SAVE10', type: 'percentage', label: 'Ten percent' });
      const snap = await snapshot(host, cart.cartId);
      assert.equal(snap.discount_total, '400');
      assert.equal(snap.discount_code, 'SAVE10');
      assert.equal(snap.adjustments.length, 1);
      assert.equal(snap.adjustments[0].source, 'promotion');
      assert.equal(snap.total, '3600');
    });
  });

  test('a fixed code is capped at the cart amount', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '700');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      await createCode(host, { code: 'FIVEOFF', type: 'fixed', value: '500', currency: 'USD' });
      await apply(host, cart.cartId, 'FIVEOFF');
      assert.equal((await snapshot(host, cart.cartId)).discount_total, '500');
      await createCode(host, { code: 'BIGOFF', type: 'fixed', value: '5000', currency: 'USD' });
      await apply(host, cart.cartId, 'BIGOFF');
      const snap = await snapshot(host, cart.cartId);
      assert.equal(snap.discount_total, '700');
      assert.equal(snap.discount_code, 'BIGOFF');
    });
  });

  test('a free shipping code removes shipping and leaves item prices alone', async () => {
    await withPromotions(async (host) => {
      const optionId = await shippingOption(host);
      const p = await seedProduct(host, '1500', { requires_shipping: true });
      const cart = await cartWith(host, [[p.variantId, 1]]);
      const shipped = await storeCall(host, 'cart', cart, 'PUT', `/store/carts/${cart.cartId}/shipping`, {
        option_id: optionId,
      });
      assert.equal(shipped.status, 200, JSON.stringify(shipped.body));
      const before = await snapshot(host, cart.cartId);
      await createCode(host, { code: 'SHIPFREE', type: 'free_shipping' });
      const answer = await apply(host, cart.cartId, 'SHIPFREE');
      assert.equal((answer as { type: string }).type, 'free_shipping');
      const after = await snapshot(host, cart.cartId);
      assert.equal(after.subtotal, before.subtotal);
      assert.equal(after.discount_total, before.shipping);
      assert.equal(after.discount_total, '500');
    });
  });

  test('an unknown or inactive code is not_found with the same answer', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      await createCode(host, { code: 'SLEEPY', type: 'percentage', value: '500', active: false });
      await rejectsWith(apply(host, cart.cartId, 'NOPE'), 'not_found');
      await rejectsWith(apply(host, cart.cartId, 'SLEEPY'), 'not_found');
      await rejectsWith(apply(host, cart.cartId, 'bad code!'), 'bad_input');
    });
  });

  test('an expired or not yet started code is a conflict with the window state', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      await createCode(host, {
        code: 'OLD',
        type: 'percentage',
        value: '500',
        starts_local: '2020-01-01T00:00',
        ends_local: '2020-01-02T00:00',
      });
      await createCode(host, { code: 'LATER', type: 'percentage', value: '500', starts_local: '2099-01-01T00:00' });
      await rejectsWith(apply(host, cart.cartId, 'OLD'), 'conflict', 'ended');
      await rejectsWith(apply(host, cart.cartId, 'LATER'), 'conflict', 'not_started');
    });
  });

  test('a cart below the minimum subtotal or in another currency is refused', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      await createCode(host, {
        code: 'BIGSPEND',
        type: 'percentage',
        value: '500',
        min_subtotal: '5000',
        currency: 'USD',
      });
      await createCode(host, { code: 'EUROS', type: 'fixed', value: '100', currency: 'EUR' });
      await rejectsWith(apply(host, cart.cartId, 'BIGSPEND'), 'bad_input', 'min_subtotal_not_met');
      await rejectsWith(apply(host, cart.cartId, 'EUROS'), 'bad_input', 'currency_mismatch');
    });
  });

  test('the same code twice uses one use and a different code swaps the claim back', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      const first = await createCode(host, { code: 'FIRST', type: 'percentage', value: '1000', usage_limit: 3 });
      const second = await createCode(host, { code: 'SECOND', type: 'percentage', value: '2000', usage_limit: 3 });
      await apply(host, cart.cartId, 'FIRST');
      await apply(host, cart.cartId, 'FIRST');
      assert.equal((await getCode(host, String(first.id))).uses_remaining, 2);
      await apply(host, cart.cartId, 'SECOND');
      assert.equal((await getCode(host, String(first.id))).uses_remaining, 3);
      assert.equal((await getCode(host, String(second.id))).uses_remaining, 2);
      const snap = await snapshot(host, cart.cartId);
      assert.equal(snap.discount_code, 'SECOND');
      assert.equal(snap.discount_total, '200');
      assert.equal(snap.adjustments.length, 1);
    });
  });

  test('product, category and collection targets limit the discount to matching lines', async () => {
    await withPromotions(async (host) => {
      const mug = await seedProduct(host, '1000');
      const hat = await seedProduct(host, '3000');
      const sock = await seedProduct(host, '500');
      const category = await host.callRoute('catalog', {
        method: 'POST',
        path: '/categories',
        params: {},
        query: {},
        headers: {},
        body: { name: 'Hats', handle: 'hats' },
      });
      const collection = await host.callRoute('catalog', {
        method: 'POST',
        path: '/collections',
        params: {},
        query: {},
        headers: {},
        body: { name: 'Feet', handle: 'feet' },
      });
      const categoryId = (category.body as { id: string }).id;
      const collectionId = (collection.body as { id: string }).id;
      for (const [productId, body] of [
        [hat.productId, { category_ids: [categoryId], collection_ids: [], tag_ids: [] }],
        [sock.productId, { category_ids: [], collection_ids: [collectionId], tag_ids: [] }],
      ] as const) {
        const linked = await host.callRoute('catalog', {
          method: 'PUT',
          path: `/products/${productId}/links`,
          params: { id: productId },
          query: {},
          headers: {},
          body,
        });
        assert.equal(linked.status, 200, JSON.stringify(linked.body));
      }
      const cart = await cartWith(host, [
        [mug.variantId, 1],
        [hat.variantId, 1],
        [sock.variantId, 2],
      ]);

      await createCode(host, {
        code: 'MUGS',
        type: 'percentage',
        value: '5000',
        targets: [{ kind: 'product', target_id: mug.productId }],
      });
      await apply(host, cart.cartId, 'MUGS');
      assert.equal((await snapshot(host, cart.cartId)).discount_total, '500');

      await createCode(host, {
        code: 'GROUPS',
        type: 'percentage',
        value: '1000',
        targets: [
          { kind: 'category', target_id: categoryId },
          { kind: 'collection', target_id: collectionId },
        ],
      });
      await apply(host, cart.cartId, 'GROUPS');
      assert.equal((await snapshot(host, cart.cartId)).discount_total, '400');
    });
  });

  test('a targeted code with no matching line is refused', async () => {
    await withPromotions(async (host) => {
      const mug = await seedProduct(host, '1000');
      const other = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[mug.variantId, 1]]);
      await createCode(host, {
        code: 'OTHERONLY',
        type: 'fixed',
        value: '100',
        currency: 'USD',
        targets: [{ kind: 'product', target_id: other.productId }],
      });
      await rejectsWith(apply(host, cart.cartId, 'OTHERONLY'), 'bad_input', 'no_eligible_items');
    });
  });

  test('a per-customer limit needs a signed-in cart and counts each customer separately', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      await createCode(host, { code: 'ONCE', type: 'percentage', value: '1000', max_per_customer: 1 });
      const guest = await cartWith(host, [[p.variantId, 1]]);
      await rejectsWith(apply(host, guest.cartId, 'ONCE'), 'bad_input', 'sign_in_required');
      const first = await customerCart(host, guest, 'cus_fake_once');
      await apply(host, first, 'ONCE');
      const other = await customerCart(host, await cartWith(host, [[p.variantId, 1]]), 'cus_fake_once_2');
      await apply(host, other, 'ONCE');
    });
  });

  test('a second cart of the same customer is refused once the per-customer limit is used', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      await createCode(host, { code: 'ONEEACH', type: 'percentage', value: '1000', max_per_customer: 1 });
      const firstGuest = await cartWith(host, [[p.variantId, 1]]);
      const firstCart = await customerCart(host, firstGuest, 'cus_fake_pc');
      await apply(host, firstCart, 'ONEEACH');
      const secondGuest = await cartWith(host, [[p.variantId, 1]]);
      const secondCart = await customerCart(host, secondGuest, 'cus_fake_pc');
      assert.notEqual(secondCart, firstCart);
      await rejectsWith(apply(host, secondCart, 'ONEEACH'), 'conflict', 'per_customer_limit_exceeded');
      await remove(host, firstCart);
      await apply(host, secondCart, 'ONEEACH');
    });
  });
});

// The testkit host counts nested call depth across every in-flight call (limit 8) and each apply calls
// the cart, which calls catalog and pricing, so at most 4 applies can run at once here. The 20-way and
// 10-way races run on the reference store in race.test.ts.
describe('concurrent redemption through the host', () => {
  test('4 concurrent applies on a usage limit 2 code give exactly 2 successes', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const code = await createCode(host, { code: 'TWO', type: 'percentage', value: '1000', usage_limit: 2 });
      const carts: string[] = [];
      for (let i = 0; i < 4; i += 1) carts.push((await cartWith(host, [[p.variantId, 1]])).cartId);
      const results = await Promise.allSettled(carts.map((cartId) => apply(host, cartId, 'TWO')));
      const exhausted = results.filter(
        (result) =>
          result.status === 'rejected' &&
          (result.reason as { details?: { reason?: string } }).details?.reason === 'code_exhausted',
      ).length;
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 2);
      assert.equal(exhausted, 2);
      assert.equal((await getCode(host, String(code.id))).uses_remaining, 0);
      const removed = await Promise.all(carts.map((cartId) => remove(host, cartId)));
      assert.equal(removed.filter((answer) => (answer as { removed: boolean }).removed).length, 2);
      assert.equal((await getCode(host, String(code.id))).uses_remaining, 2);
    });
  });

  test('4 concurrent applies by one customer on a one-per-customer code give exactly 1 success', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      await createCode(host, { code: 'SOLO', type: 'percentage', value: '1000', max_per_customer: 1 });
      const carts: string[] = [];
      for (let i = 0; i < 4; i += 1) {
        carts.push(await customerCart(host, await cartWith(host, [[p.variantId, 1]]), 'cus_fake_race'));
      }
      assert.equal(new Set(carts).size, 4);
      const results = await Promise.allSettled(carts.map((cartId) => apply(host, cartId, 'SOLO')));
      assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
      for (const result of results) {
        if (result.status === 'rejected') assert.equal((result.reason as { code?: string }).code, 'conflict');
      }
    });
  });
});

describe('remove a code', () => {
  test('clears the adjustment, deletes the claim and returns the use without passing the limit', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      const code = await createCode(host, { code: 'BACK', type: 'percentage', value: '1000', usage_limit: 2 });
      assert.deepEqual(await remove(host, cart.cartId), { removed: false });
      await apply(host, cart.cartId, 'BACK');
      assert.equal((await getCode(host, String(code.id))).uses_remaining, 1);
      assert.deepEqual(await remove(host, cart.cartId), { removed: true });
      assert.equal((await getCode(host, String(code.id))).uses_remaining, 2);
      const snap = await snapshot(host, cart.cartId);
      assert.equal(snap.discount_total, '0');
      assert.equal(snap.discount_code, null);
      assert.deepEqual(await remove(host, cart.cartId), { removed: false });
      assert.equal((await getCode(host, String(code.id))).uses_remaining, 2);
    });
  });
});

describe('storefront routes', () => {
  test('need the cart token and apply and remove through the cart view', async () => {
    await withPromotions(async (host) => {
      const p = await seedProduct(host, '1000');
      const cart = await cartWith(host, [[p.variantId, 1]]);
      await createCode(host, { code: 'STORE10', type: 'percentage', value: '1000' });
      const path = `/store/carts/${cart.cartId}/promotion`;
      const anonymous = await host.callRoute('promotions', {
        method: 'POST',
        path,
        params: { id: cart.cartId },
        query: {},
        headers: {},
        body: { code: 'STORE10' },
      });
      assert.equal(errorOf(anonymous).code, 'forbidden');
      const applied = await storeCall(host, 'promotions', cart, 'POST', path, { code: 'store10' });
      assert.equal(applied.status, 200, JSON.stringify(applied.body));
      assert.deepEqual(applied.body, { code: 'STORE10', type: 'percentage', label: 'STORE10' });
      const view = await storeCall(host, 'cart', cart, 'GET', `/store/carts/${cart.cartId}`, null);
      assert.equal((view.body as { discount_total: string }).discount_total, '100');
      const removed = await storeCall(host, 'promotions', cart, 'DELETE', path, null);
      assert.deepEqual(removed.body, { removed: true });
      const bad = await storeCall(host, 'promotions', cart, 'POST', path, { code: 'STORE10', extra: true });
      assert.equal(errorOf(bad).code, 'bad_input');
    });
  });
});
