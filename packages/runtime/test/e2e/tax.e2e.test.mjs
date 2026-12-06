import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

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

async function seedStock(commerce, variantId, available = 10) {
  const answer = await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(answer.status === 200 || answer.status === 201, await answer.clone().text());
}

async function placeOrder(commerce, { cartId, key }) {
  const answer = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(answer.status, 201, await answer.clone().text());
  return answer.json();
}

test('tax: rate table, classes and stored tax lines through checkout on PostgreSQL', {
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

  const reduced = await commerce.call('PUT', '/plugins/tax-manual/classes', {
    body: { code: 'reduced', label: 'Reduced' },
  });
  assert.ok(reduced.status === 200 || reduced.status === 201, await reduced.clone().text());

  const rateCalls = [
    {
      country: 'IN',
      tax_class: 'standard',
      rate_bps: 1800,
      name: 'GST 18',
      jurisdiction: 'IN',
      priority: 0,
    },
    {
      country: 'IN',
      region: 'IN-KA',
      tax_class: 'standard',
      rate_bps: 2000,
      name: 'GST KA',
      jurisdiction: 'IN-KA',
      priority: 1,
    },
    {
      country: 'IN',
      tax_class: 'reduced',
      rate_bps: 500,
      name: 'GST 5',
      jurisdiction: 'IN',
      priority: 0,
    },
    {
      country: 'IN',
      tax_class: 'standard',
      rate_bps: 5000,
      name: 'Ended',
      jurisdiction: 'IN',
      priority: 99,
      starts_at: '2020-01-01T00:00:00.000Z',
      ends_at: '2021-01-01T00:00:00.000Z',
    },
  ];
  for (const body of rateCalls) {
    const answer = await commerce.call('PUT', '/plugins/tax-manual/rates', { body });
    assert.ok(answer.status === 200 || answer.status === 201, await answer.clone().text());
  }

  const standardSku = `TAX-S-${randomBytes(2).toString('hex')}`;
  const reducedSku = `TAX-R-${randomBytes(2).toString('hex')}`;
  const standardProduct = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Standard taxed',
      handle: `tax-std-${randomBytes(2).toString('hex')}`,
      status: 'published',
      price_min_minor: '1000',
      available: true,
      variants: [{ sku: standardSku, weight_grams: 100, tax_class: 'standard' }],
    },
  });
  assert.equal(standardProduct.status, 201, await standardProduct.clone().text());
  const standardVariantId = (await standardProduct.json()).variants[0].id;

  const reducedProduct = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Reduced taxed',
      handle: `tax-red-${randomBytes(2).toString('hex')}`,
      status: 'published',
      price_min_minor: '2000',
      available: true,
      variants: [{ sku: reducedSku, weight_grams: 100, tax_class: 'reduced' }],
    },
  });
  assert.equal(reducedProduct.status, 201, await reducedProduct.clone().text());
  const reducedVariantId = (await reducedProduct.json()).variants[0].id;

  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: standardVariantId, currency: 'INR', amount: '1000' },
  });
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: reducedVariantId, currency: 'INR', amount: '2000' },
  });
  await seedStock(commerce, standardVariantId);
  await seedStock(commerce, reducedVariantId);

  const { optionId: inOptionId } = await seedManualShipping(commerce, {
    label: 'IN Flat',
    amount: '100',
    currency: 'INR',
    estimated_days: 3,
    countries: ['IN'],
  });
  const { optionId: usOptionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '100',
    currency: 'INR',
    estimated_days: 5,
    countries: ['US'],
  });

  // Regional destination: standard picks IN-KA at 2000 bps; reduced picks country-wide 500.
  const cartKa = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'INR', country: 'IN', region: 'IN-KA' },
  });
  assert.equal(cartKa.status, 201, await cartKa.clone().text());
  const cartKaId = (await cartKa.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cartKaId}/lines`, {
    body: { variant_id: standardVariantId, quantity: 1 },
  });
  await commerce.call('POST', `/plugins/cart/carts/${cartKaId}/lines`, {
    body: { variant_id: reducedVariantId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cartKaId}/shipping`, {
    body: { option_id: inOptionId },
  });
  await putCartAddresses(commerce, cartKaId, {
    country: 'IN',
    region: 'IN-KA',
    postal_code: '560001',
    city: 'Bengaluru',
  });

  const orderKa = await placeOrder(commerce, {
    cartId: cartKaId,
    key: `tax-ka-${randomBytes(3).toString('hex')}`,
  });
  assert.equal(orderKa.lines.length, 2);
  const standardLine = orderKa.lines.find((line) => line.sku === standardSku);
  const reducedLine = orderKa.lines.find((line) => line.sku === reducedSku);
  assert.ok(standardLine);
  assert.ok(reducedLine);
  assert.equal(standardLine.tax_lines[0].jurisdiction, 'IN-KA');
  assert.equal(standardLine.tax_lines[0].rate_bps, 2000);
  assert.equal(standardLine.tax_lines[0].tax, '200');
  assert.equal(standardLine.tax_lines[0].rounding, 'half_up');
  assert.equal(reducedLine.tax_lines[0].jurisdiction, 'IN');
  assert.equal(reducedLine.tax_lines[0].rate_bps, 500);
  assert.equal(reducedLine.tax_lines[0].tax, '100');
  assert.equal(reducedLine.tax_lines[0].rounding, 'half_up');
  // Line taxes 200 + 100; shipping 100 at the KA standard rate (2000 bps) → 20.
  const lineTaxSum = BigInt(standardLine.tax_lines[0].tax) + BigInt(reducedLine.tax_lines[0].tax);
  assert.equal(String(lineTaxSum + 20n), orderKa.tax_total);
  assert.equal(orderKa.tax_total, '320');

  // Country with no rule → tax zero.
  const cartUs = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'INR', country: 'US' },
  });
  const cartUsId = (await cartUs.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cartUsId}/lines`, {
    body: { variant_id: standardVariantId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cartUsId}/shipping`, {
    body: { option_id: usOptionId },
  });
  await putCartAddresses(commerce, cartUsId);
  const orderUs = await placeOrder(commerce, {
    cartId: cartUsId,
    key: `tax-us-${randomBytes(3).toString('hex')}`,
  });
  assert.equal(orderUs.tax_total, '0');
  for (const line of orderUs.lines) {
    assert.equal(line.tax_lines[0].tax, '0');
    assert.equal(line.tax_lines[0].rate_bps, 0);
  }

  // Inclusive listed price stays the order total for the line (plus shipping).
  const inclusiveSku = `TAX-I-${randomBytes(2).toString('hex')}`;
  const inclusiveProduct = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Inclusive priced',
      handle: `tax-inc-${randomBytes(2).toString('hex')}`,
      status: 'published',
      price_min_minor: '1000',
      available: true,
      variants: [{ sku: inclusiveSku, weight_grams: 100, tax_class: 'standard' }],
    },
  });
  assert.equal(inclusiveProduct.status, 201, await inclusiveProduct.clone().text());
  const inclusiveVariantId = (await inclusiveProduct.json()).variants[0].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: {
      variant_id: inclusiveVariantId,
      currency: 'INR',
      amount: '1000',
      includes_tax: true,
    },
  });
  await seedStock(commerce, inclusiveVariantId);

  const cartInc = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'INR', country: 'IN' },
  });
  const cartIncId = (await cartInc.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cartIncId}/lines`, {
    body: { variant_id: inclusiveVariantId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cartIncId}/shipping`, {
    body: { option_id: inOptionId },
  });
  await putCartAddresses(commerce, cartIncId, {
    country: 'IN',
    region: null,
    postal_code: '560001',
    city: 'Bengaluru',
  });
  const orderInc = await placeOrder(commerce, {
    cartId: cartIncId,
    key: `tax-inc-${randomBytes(3).toString('hex')}`,
  });
  assert.equal(orderInc.lines[0].line_total, '1000');
  assert.equal(orderInc.lines[0].tax_lines[0].tax, '153');
  assert.equal(orderInc.lines[0].tax_lines[0].rate_bps, 1800);
  assert.equal(orderInc.subtotal, '847');
  // shipping 100 exclusive at 1800 → 18; total = 847 + 100 + 153 + 18 = 1118
  assert.equal(orderInc.tax_total, '171');
  assert.equal(orderInc.total, '1118');
});
