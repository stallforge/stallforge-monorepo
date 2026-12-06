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

async function seedCatalog(commerce) {
  const sku = `CUS-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: `Customer Widget ${sku}`,
      handle: `customer-${randomBytes(3).toString('hex')}`,
      price_min_minor: '1500',
      available: true,
      variants: [{ sku, weight_grams: 100, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '1500' },
  });
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 20,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  return variantId;
}

test('customers: addresses, guest validate, duplicate email, scope and guest checkout on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');

  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const email = `ada-${randomBytes(3).toString('hex')}@example.com`;
  const created = await commerce.call('POST', '/plugins/customers/customers', {
    body: { email, first_name: 'Ada', last_name: 'Lovelace' },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const customer = await created.json();
  assert.equal(customer.email, email);

  const home = await commerce.call('POST', `/plugins/customers/customers/${customer.id}/addresses`, {
    body: {
      first_name: 'Ada',
      last_name: 'Lovelace',
      line1: '1 Main St',
      city: 'Sacramento',
      region: 'US-CA',
      postal_code: '95814',
      country: 'US',
    },
  });
  assert.equal(home.status, 201, await home.clone().text());
  const homeBody = await home.json();
  assert.match(homeBody.formatted, /Ada Lovelace/);
  assert.match(homeBody.formatted, /Sacramento US-CA 95814/);

  const work = await commerce.call('POST', `/plugins/customers/customers/${customer.id}/addresses`, {
    body: {
      first_name: 'Ada',
      last_name: 'Lovelace',
      company: 'Analytical',
      line1: '2 Work Ave',
      city: 'San Francisco',
      region: 'US-CA',
      postal_code: '94105',
      country: 'US',
    },
  });
  assert.equal(work.status, 201, await work.clone().text());
  const workBody = await work.json();
  assert.match(workBody.formatted, /Analytical/);

  const listed = await commerce.call('GET', `/plugins/customers/customers/${customer.id}/addresses`);
  assert.equal(listed.status, 200);
  const addresses = await listed.json();
  assert.equal(addresses.items.length, 2);
  assert.ok(addresses.items.every((row) => typeof row.formatted === 'string' && row.formatted.length > 0));

  const duplicate = await commerce.call('POST', '/plugins/customers/customers', {
    body: { email },
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error?.code, 'conflict');

  const badCountry = await commerce.call('POST', '/plugins/customers/addresses/validate', {
    body: {
      address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main',
        city: 'Nowhere',
        postal_code: '000',
        country: 'ZZ',
      },
    },
  });
  assert.equal(badCountry.status, 400);
  assert.equal((await badCountry.json()).error?.code, 'bad_input');

  const guestValidate = await commerce.call('POST', '/plugins/customers/addresses/validate', {
    body: {
      address: {
        first_name: 'Guest',
        last_name: 'Buyer',
        line1: '9 Guest Rd',
        city: 'Berlin',
        postal_code: '10115',
        country: 'DE',
      },
    },
  });
  assert.equal(guestValidate.status, 200, await guestValidate.clone().text());
  const guestBody = await guestValidate.json();
  assert.equal(guestBody.address.country, 'DE');
  assert.match(guestBody.formatted, /Guest Buyer/);

  const otherStoreId = `store_${randomBytes(6).toString('hex')}`;
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
    [otherStoreId, scope.tenant, 'Second store', 'active', new Date().toISOString()],
  );
  const foreign = await commerce.readRows('customers', 'customers', undefined, {
    tenant: scope.tenant,
    store: otherStoreId,
  });
  assert.equal(foreign.items.length, 0, 'a second store scope sees none of the first store customers');

  await defineOrderSeries(commerce);
  const variantId = await seedCatalog(commerce);
  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '500',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });

  const beforeGuest = await commerce.readRows('customers', 'customers');
  const knownIds = new Set(beforeGuest.items.map((row) => row.id));

  const cartRes = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;
  await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, {
    body: { option_id: optionId },
  });
  await putCartAddresses(commerce, cartId);

  const key = `cus-${randomBytes(4).toString('hex')}`;
  const orderRes = await commerce.call('POST', '/plugins/orders/checkout', {
    headers: { 'Idempotency-Key': key },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(orderRes.status, 201, await orderRes.clone().text());

  const afterGuest = await commerce.readRows('customers', 'customers');
  const newCustomers = afterGuest.items.filter((row) => !knownIds.has(row.id));
  assert.equal(newCustomers.length, 0, 'guest checkout creates no customer row');
});
