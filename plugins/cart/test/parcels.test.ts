import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { createTestkitAdapter } from '#sdk/conformance';
import { putStoreLine, storeCart, withCommerce } from './support/commerce.ts';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

const usAddress = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '1 Main St',
  city: 'Sacramento',
  region: 'US-CA',
  postal_code: '95814',
  country: 'US',
};

async function priceVariant(host: Host, variantId: string, amount: string) {
  const priced = await host.callRoute('pricing', {
    method: 'PUT',
    path: '/prices',
    params: {},
    query: {},
    headers: {},
    body: { variant_id: variantId, currency: 'USD', amount },
  });
  assert.ok(priced.status === 200 || priced.status === 201, JSON.stringify(priced.body));
}

async function seedWeightOption(host: Host) {
  const zone = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/zones',
    params: {},
    query: {},
    headers: {},
    body: { name: 'United States', countries: ['US'] },
  });
  assert.equal(zone.status, 201, JSON.stringify(zone.body));
  const zoneId = (zone.body as { id: string }).id;
  const option = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: '/options',
    params: {},
    query: {},
    headers: {},
    body: {
      zone_id: zoneId,
      type: 'weight_tier',
      label: 'Weight',
      amount: '0',
      currency: 'USD',
      estimated_days: 3,
    },
  });
  assert.equal(option.status, 201, JSON.stringify(option.body));
  const optionId = (option.body as { id: string }).id;
  const tiers = await host.callRoute('shipping-manual', {
    method: 'PUT',
    path: `/options/${optionId}/tiers`,
    params: { id: optionId },
    query: {},
    headers: {},
    body: {
      tiers: [
        { min_weight_grams: 0, max_weight_grams: 1000, amount: '500' },
        { min_weight_grams: 1000, max_weight_grams: null, amount: '900' },
      ],
    },
  });
  assert.equal(tiers.status, 200, JSON.stringify(tiers.body));
  return optionId;
}

async function assertThreeSites(host: Host, cart: { cartId: string; token: string }, expected: string) {
  const options = await host.callRoute('cart', {
    method: 'GET',
    path: `/store/carts/${cart.cartId}/shipping-options`,
    params: { id: cart.cartId },
    query: {},
    headers: { 'x-cart-token': cart.token },
    body: null,
  });
  assert.equal(options.status, 200, JSON.stringify(options.body));
  const listed = (options.body as { options: Array<{ rate_id: string; amount: string }> }).options;
  assert.equal(listed.length, 1, JSON.stringify(options.body));
  assert.equal(listed[0].amount, expected);

  const put = await host.callRoute('cart', {
    method: 'PUT',
    path: `/store/carts/${cart.cartId}/shipping`,
    params: { id: cart.cartId },
    query: {},
    headers: { 'x-cart-token': cart.token },
    body: { option_id: listed[0].rate_id },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal((put.body as { shipping: string }).shipping, expected);

  const view = await host.callRoute('cart', {
    method: 'GET',
    path: `/store/carts/${cart.cartId}`,
    params: { id: cart.cartId },
    query: {},
    headers: { 'x-cart-token': cart.token },
    body: null,
  });
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.equal((view.body as { shipping: string }).shipping, expected);
}

test('cart uses chargeable weight for shipping options, selection and totals', async () => {
  await withCommerce(async (host) => {
    await seedWeightOption(host);

    const volumetric = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Heavy Box',
        handle: 'heavy-box',
        price_min_minor: '1000',
        available: true,
        status: 'published',
        variants: [
          {
            sku: 'HVY-1',
            weight_grams: 300,
            length_mm: 300,
            width_mm: 300,
            height_mm: 300,
            requires_shipping: true,
            tax_class: 'standard',
          },
        ],
      },
    });
    assert.equal(volumetric.status, 201, JSON.stringify(volumetric.body));
    const heavyId = (volumetric.body as { variants: Array<{ id: string }> }).variants[0].id;
    await priceVariant(host, heavyId, '1000');

    const plain = await host.callRoute('catalog', {
      method: 'POST',
      path: '/products',
      params: {},
      query: {},
      headers: {},
      body: {
        title: 'Light Mug',
        handle: 'light-mug',
        price_min_minor: '1000',
        available: true,
        status: 'published',
        variants: [{ sku: 'LGT-1', weight_grams: 300, requires_shipping: true, tax_class: 'standard' }],
      },
    });
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
    const lightId = (plain.body as { variants: Array<{ id: string }> }).variants[0].id;
    await priceVariant(host, lightId, '1000');

    const heavyCart = await storeCart(host);
    await host.callRoute('cart', {
      method: 'PUT',
      path: `/store/carts/${heavyCart.cartId}/addresses`,
      params: { id: heavyCart.cartId },
      query: {},
      headers: { 'x-cart-token': heavyCart.token },
      body: { email: 'heavy@example.com', shipping_address: usAddress, billing_address: usAddress },
    });
    await putStoreLine(host, heavyCart, heavyId, 1);
    await assertThreeSites(host, heavyCart, '900');

    const lightCart = await storeCart(host);
    await host.callRoute('cart', {
      method: 'PUT',
      path: `/store/carts/${lightCart.cartId}/addresses`,
      params: { id: lightCart.cartId },
      query: {},
      headers: { 'x-cart-token': lightCart.token },
      body: { email: 'light@example.com', shipping_address: usAddress, billing_address: usAddress },
    });
    await putStoreLine(host, lightCart, lightId, 1);
    await assertThreeSites(host, lightCart, '500');
  });
});
