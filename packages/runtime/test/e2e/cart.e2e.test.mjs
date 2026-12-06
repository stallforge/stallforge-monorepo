import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

const usAddress = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '1 Main St',
  city: 'Sacramento',
  region: 'US-CA',
  postal_code: '95814',
  country: 'US',
};

async function defineOrderSeries(commerce) {
  const scope = commerce.scope();
  const numbers = commerce.h.kernel.services.numbers;
  for (const def of [
    { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
    { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
  ]) {
    await numbers.transaction(scope, (tx) => numbers.define(tx, scope, def));
  }
}

async function seedVariant(commerce, { amount, requiresShipping = true, skuPrefix = 'CRT' }) {
  const sku = `${skuPrefix}-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: `Cart Widget ${sku}`,
      handle: `cart-${randomBytes(3).toString('hex')}`,
      price_min_minor: amount,
      available: true,
      variants: [
        {
          sku,
          weight_grams: 250,
          tax_class: 'standard',
          requires_shipping: requiresShipping,
        },
      ],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount },
  });
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 50,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  return variantId;
}

test('cart: physical and digital snapshots, quantity rules and adjustments on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await defineOrderSeries(commerce);

  await commerce.call('PUT', '/plugins/tax-manual/rates', {
    body: {
      country: 'US',
      tax_class: 'standard',
      rate_bps: 1000,
      name: 'US 10',
      jurisdiction: 'US',
    },
  });

  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '500',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });

  // Physical cart with both addresses and an email.
  const physicalId = await seedVariant(commerce, { amount: '2000', requiresShipping: true });
  const physicalCart = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(physicalCart.status, 201, await physicalCart.clone().text());
  const physicalCartId = (await physicalCart.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${physicalCartId}/lines`, {
    body: { variant_id: physicalId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${physicalCartId}/addresses`, {
    body: {
      email: ' Buyer@Example.COM ',
      shipping_address: usAddress,
      billing_address: usAddress,
    },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${physicalCartId}/shipping`, {
    body: { option_id: optionId },
  });
  const physicalSnap = await commerce.callService('cart', 'snapshot', { cart_id: physicalCartId });
  assert.equal(physicalSnap.requires_shipping, true);
  assert.equal(physicalSnap.subtotal, '2000');
  assert.equal(physicalSnap.shipping, '500');
  assert.match(String(physicalSnap.tax), /^\d+$/);
  assert.match(String(physicalSnap.total), /^\d+$/);
  assert.equal(
    BigInt(physicalSnap.subtotal) + BigInt(physicalSnap.shipping) + BigInt(physicalSnap.tax),
    BigInt(physicalSnap.total),
  );
  assert.equal(physicalSnap.email, 'buyer@example.com');

  // Digital-only cart: billing only, shipping "0", then checkout.
  const digitalId = await seedVariant(commerce, {
    amount: '1500',
    requiresShipping: false,
    skuPrefix: 'DIG',
  });
  const digitalCart = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  const digitalCartId = (await digitalCart.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${digitalCartId}/lines`, {
    body: { variant_id: digitalId, quantity: 1 },
  });
  await putCartAddresses(commerce, digitalCartId, { billing_only: true, email: 'digital@example.com' });
  const digitalSnap = await commerce.callService('cart', 'snapshot', { cart_id: digitalCartId });
  assert.equal(digitalSnap.requires_shipping, false);
  assert.equal(digitalSnap.shipping, '0');
  assert.equal(digitalSnap.shipping_option_id, null);
  const digitalOrder = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': `crt-dig-${randomBytes(4).toString('hex')}` },
    body: { cart_id: digitalCartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(digitalOrder.status, 201, await digitalOrder.clone().text());
  const digitalBody = await digitalOrder.json();
  assert.equal(digitalBody.total, digitalSnap.total);

  // Quantity below a rule minimum is refused before checkout.
  const ruledId = await seedVariant(commerce, { amount: '900', skuPrefix: 'QTY' });
  const rule = await commerce.call('PUT', `/plugins/pricing/quantity-rules/${ruledId}`, {
    body: { min: 5, max: 20, increment: 5 },
  });
  assert.ok(rule.status < 300, await rule.clone().text());
  const ruledCart = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  const ruledCartId = (await ruledCart.json()).id;
  const refused = await commerce.call('POST', `/plugins/cart/carts/${ruledCartId}/lines`, {
    body: { variant_id: ruledId, quantity: 1 },
  });
  assert.equal(refused.status, 400, await refused.clone().text());
  const refusedBody = await refused.json();
  assert.equal(refusedBody.error?.code, 'bad_input');
  assert.match(String(refusedBody.error?.message ?? ''), new RegExp(ruledId));

  // Adjustments through the cart service move the snapshot total.
  const adjCart = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  const adjCartId = (await adjCart.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${adjCartId}/lines`, {
    body: { variant_id: physicalId, quantity: 1 },
  });
  await putCartAddresses(commerce, adjCartId);
  await commerce.call('PUT', `/plugins/cart/carts/${adjCartId}/shipping`, {
    body: { option_id: optionId },
  });
  const beforeAdj = await commerce.callService('cart', 'snapshot', { cart_id: adjCartId });
  await commerce.callService('cart', 'set_adjustments', {
    cart_id: adjCartId,
    source: 'promo',
    adjustments: [{ kind: 'discount', label: 'Welcome', amount: '100' }],
  });
  const afterAdj = await commerce.callService('cart', 'snapshot', { cart_id: adjCartId });
  assert.equal(afterAdj.discount_total, '100');
  assert.equal(BigInt(afterAdj.total), BigInt(beforeAdj.total) - 100n);
  assert.ok(afterAdj.adjustments.some((row) => row.source === 'promo' && row.amount === '100'));
});
