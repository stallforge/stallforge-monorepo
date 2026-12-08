import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { loadStorefrontSpec, responseSchemaFor } from '../../../contracts/src/openapi/load.mjs';
import { bootCommerce, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const ORIGIN = 'https://shop.example.test';
const clientModuleUrl = pathToFileURL(
  fileURLToPath(new URL('../../../storefront-client/src/index.mjs', import.meta.url)),
).href;

const NOT_EXERCISED = new Map([['requestDeletion', 'irreversible; covered by the privacy suite']]);
// resetPassword and verifyEmail success paths need a mailed token; their 400 paths are exercised below.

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

async function createPublishableKey(commerce, { tenant, store, origins }) {
  const created = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pk-${randomBytes(4).toString('hex')}` },
    body: {
      tenant_id: tenant,
      store_id: store,
      allowed_origins: origins,
      allowed_routes: [],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  return created.json();
}

const usAddress = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '1 Main St',
  city: 'Sacramento',
  region: 'US-CA',
  postal_code: '95814',
  country: 'US',
};

test('storefront contract: generated client answers match the OpenAPI document on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const { createStorefrontClient, readSessionToken } = await import(clientModuleUrl);
  const commerce = await bootCommerce(t);
  const scope = commerce.scope();
  await defineOrderSeries(commerce);
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('orders', 'capture_mode', 'manual', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('orders', 'policy_version', '2026-01', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('orders', 'terms_url', 'https://shop.example.test/terms', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('orders', 'privacy_url', 'https://shop.example.test/privacy', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });
  await commerce.setSetting('customer-accounts', 'email_verification_enabled', false, {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const key = await createPublishableKey(commerce, {
    tenant: scope.tenant,
    store: scope.store,
    origins: [ORIGIN],
  });

  const skuA = `SF-${randomBytes(3).toString('hex')}`;
  const skuB = `SF-${randomBytes(3).toString('hex')}`;
  const handle = `sf-mug-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Storefront Mug',
      handle,
      price_min_minor: '1299',
      available: true,
      variants: [
        { sku: skuA, weight_grams: 350, tax_class: 'standard', options: { Size: 'S' } },
        { sku: skuB, weight_grams: 400, tax_class: 'standard', options: { Size: 'M' } },
      ],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  const variantId2 = product.variants[1].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'INR', amount: '1299' },
  });
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId2, currency: 'INR', amount: '1499' },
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
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId2,
      location_id: 'main',
      available: 20,
      manage_inventory: true,
      allow_backorder: false,
    },
  });

  const category = await commerce.call('POST', '/plugins/catalog/categories', {
    body: { name: 'Drinkware', handle: `drinkware-${randomBytes(2).toString('hex')}` },
  });
  assert.equal(category.status, 201, await category.clone().text());
  const collection = await commerce.call('POST', '/plugins/catalog/collections', {
    body: { name: 'Summer', handle: `summer-${randomBytes(2).toString('hex')}` },
  });
  assert.equal(collection.status, 201, await collection.clone().text());
  const collectionBody = await collection.json();

  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '500',
    currency: 'INR',
    estimated_days: 3,
    countries: ['US'],
  });

  const promo = await commerce.call('POST', '/plugins/promotions/codes', {
    headers: { 'Idempotency-Key': `promo-${randomBytes(3).toString('hex')}` },
    body: {
      code: `SAVE${randomBytes(2).toString('hex').toUpperCase()}`,
      type: 'percentage',
      value: 1000,
      label: 'Save 10%',
    },
  });
  assert.equal(promo.status, 201, await promo.clone().text());
  const promoCode = (await promo.json()).code;

  async function kernelFetch(url, init = {}) {
    const parsed = new URL(url);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    let body;
    if (init.body !== undefined && init.body !== null && init.body !== '') {
      body = JSON.parse(String(init.body));
    }
    return commerce.h.call(init.method ?? 'GET', `${parsed.pathname}${parsed.search}`, { body, headers });
  }

  const client = createStorefrontClient({
    baseUrl: 'https://shop-api.example.test',
    publishableKey: key.key,
    origin: ORIGIN,
    fetch: kernelFetch,
  });

  const spec = loadStorefrontSpec();
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  const seen = new Map();

  async function expectDocumented(operationId, result) {
    const schema = responseSchemaFor(spec, operationId, String(result.status));
    assert.ok(schema, `${operationId} answered ${result.status}, which the document does not list`);
    const validate = ajv.compile(schema);
    const body = result.ok ? result.body : { error: result.error };
    assert.ok(validate(body), `${operationId} ${result.status}: ${ajv.errorsText(validate.errors)}`);
    seen.set(operationId, [...(seen.get(operationId) ?? []), result.status]);
    return result;
  }

  await expectDocumented('listProducts', await client.listProducts({ limit: 10 }));
  await expectDocumented('listProducts', await client.listProducts({ limit: 10, currency: 'INR' }));
  await expectDocumented('getProduct', await client.getProduct({ id: product.id, currency: 'INR' }));
  await expectDocumented('getProductByHandle', await client.getProductByHandle({ handle, currency: 'INR' }));
  await expectDocumented('searchProducts', await client.searchProducts({ q: 'mug', limit: 5, currency: 'INR' }));
  await expectDocumented('listCategories', await client.listCategories());
  await expectDocumented('listCollections', await client.listCollections());
  await expectDocumented(
    'getCollectionByHandle',
    await client.getCollectionByHandle({ handle: collectionBody.handle }),
  );
  await expectDocumented('listRegions', await client.listRegions());

  const cart = await expectDocumented(
    'createCart',
    await client.createCart({ body: { currency: 'INR', country: 'US' } }),
  );
  const cartToken = cart.headers.get('x-cart-token');
  assert.equal(typeof cartToken, 'string');
  const cartId = cart.body.id;
  await expectDocumented('getCart', await client.getCart({ id: cartId, cartToken }));
  await expectDocumented(
    'setCartLine',
    await client.setCartLine({ id: cartId, variant_id: variantId, cartToken, body: { quantity: 1 } }),
  );
  await expectDocumented(
    'setCartAddresses',
    await client.setCartAddresses({
      id: cartId,
      cartToken,
      body: {
        email: 'buyer@example.test',
        shipping_address: usAddress,
        billing_address: usAddress,
      },
    }),
  );
  await expectDocumented('listShippingOptions', await client.listShippingOptions({ id: cartId, cartToken }));
  await expectDocumented(
    'setCartShippingOption',
    await client.setCartShippingOption({
      id: cartId,
      cartToken,
      body: { option_id: optionId },
    }),
  );
  await expectDocumented(
    'applyPromotion',
    await client.applyPromotion({ id: cartId, cartToken, body: { code: promoCode } }),
  );
  await expectDocumented('removePromotion', await client.removePromotion({ id: cartId, cartToken }));
  await expectDocumented(
    'applyPromotion',
    await client.applyPromotion({ id: cartId, cartToken, body: { code: promoCode } }),
  );

  await expectDocumented('getCheckoutPolicy', await client.getCheckoutPolicy());
  const consent = {
    terms: { accepted: true, policy_version: '2026-01' },
    marketing: false,
  };
  const started = await expectDocumented(
    'startCheckout',
    await client.startCheckout({
      idempotencyKey: `start-${randomBytes(4).toString('hex')}`,
      body: { cart_id: cartId, payment: { provider: 'manual' }, consent },
    }),
  );
  const completed = await expectDocumented(
    'completeCheckout',
    await client.completeCheckout({
      idempotencyKey: `complete-${randomBytes(4).toString('hex')}`,
      body: { attempt_id: started.body.attempt_id, payment: { token: 'tok_manual_ok' } },
    }),
  );
  assert.equal(completed.status, 201);
  const orderNumber = completed.body.number;
  await expectDocumented(
    'lookupOrder',
    await client.lookupOrder({ body: { number: orderNumber, email: 'buyer@example.test' } }),
  );

  // Second cart for single-call checkout
  const cart2 = await expectDocumented(
    'createCart',
    await client.createCart({ body: { currency: 'INR', country: 'US' } }),
  );
  const cart2Token = cart2.headers.get('x-cart-token');
  await expectDocumented(
    'setCartLine',
    await client.setCartLine({
      id: cart2.body.id,
      variant_id: variantId2,
      cartToken: cart2Token,
      body: { quantity: 1 },
    }),
  );
  await expectDocumented(
    'setCartAddresses',
    await client.setCartAddresses({
      id: cart2.body.id,
      cartToken: cart2Token,
      body: { email: 'buyer@example.test', shipping_address: usAddress, billing_address: usAddress },
    }),
  );
  await expectDocumented(
    'removeCartLine',
    await client.removeCartLine({
      id: cart2.body.id,
      variant_id: variantId2,
      cartToken: cart2Token,
    }),
  );
  await expectDocumented(
    'setCartLine',
    await client.setCartLine({
      id: cart2.body.id,
      variant_id: variantId2,
      cartToken: cart2Token,
      body: { quantity: 1 },
    }),
  );
  await expectDocumented(
    'setCartShippingOption',
    await client.setCartShippingOption({
      id: cart2.body.id,
      cartToken: cart2Token,
      body: { option_id: optionId },
    }),
  );
  await expectDocumented(
    'checkout',
    await client.checkout({
      idempotencyKey: `checkout-${randomBytes(4).toString('hex')}`,
      body: { cart_id: cart2.body.id, payment: { provider: 'manual' }, consent },
    }),
  );

  await expectDocumented('getPaymentOrigins', await client.getPaymentOrigins());

  const email = `buyer-${randomBytes(3).toString('hex')}@example.test`;
  const password = 'Correct-Horse-Battery-1';
  await expectDocumented(
    'registerCustomer',
    await client.registerCustomer({
      body: { email, password, first_name: 'Ada', last_name: 'Lovelace' },
    }),
  );
  const signedIn = await expectDocumented('signIn', await client.signIn({ body: { email, password } }));
  const session = readSessionToken(signedIn.headers);
  assert.equal(typeof session, 'string');
  await expectDocumented('getMe', await client.getMe({ customerSession: session }));
  await expectDocumented(
    'updateMe',
    await client.updateMe({ customerSession: session, body: { first_name: 'Augusta' } }),
  );
  const createdAddress = await expectDocumented(
    'createAddress',
    await client.createAddress({ customerSession: session, body: { ...usAddress, is_default: true } }),
  );
  await expectDocumented('listAddresses', await client.listAddresses({ customerSession: session }));
  await expectDocumented(
    'updateAddress',
    await client.updateAddress({
      id: createdAddress.body.address.id,
      customerSession: session,
      body: { ...usAddress, city: 'Davis' },
    }),
  );
  await expectDocumented(
    'deleteAddress',
    await client.deleteAddress({ id: createdAddress.body.address.id, customerSession: session }),
  );
  await expectDocumented('listMyOrders', await client.listMyOrders({ customerSession: session, limit: 10 }));
  // Guest claim needs a verified email; mark verified through the customers staff route when present.
  const customers = await commerce.call('GET', `/plugins/customers/customers?email=${encodeURIComponent(email)}`);
  if (customers.status === 200) {
    const items = (await customers.json()).items ?? [];
    const row = items.find((item) => item.email === email);
    if (row) {
      await commerce.call('PATCH', `/plugins/customers/customers/${row.id}`, {
        body: { email_verified_at: new Date().toISOString() },
      });
    }
  }
  await expectDocumented('claimGuestOrders', await client.claimGuestOrders({ customerSession: session }));
  await expectDocumented(
    'exportMyData',
    await client.exportMyData({
      customerSession: session,
      idempotencyKey: `export-${randomBytes(4).toString('hex')}`,
    }),
  );
  await expectDocumented(
    'requestEmailVerification',
    await client.requestEmailVerification({ customerSession: session }),
  );
  const ordersPage = seen.get('listMyOrders');
  assert.ok(ordersPage);
  // getMyOrder: use first order if any, otherwise accept 404
  const listedOrders = await client.listMyOrders({ customerSession: session, limit: 10 });
  if (listedOrders.ok && listedOrders.body.items.length > 0) {
    await expectDocumented(
      'getMyOrder',
      await client.getMyOrder({ id: listedOrders.body.items[0].id, customerSession: session }),
    );
  } else {
    await expectDocumented(
      'getMyOrder',
      await client.getMyOrder({ id: 'ord_missing_example', customerSession: session }),
    );
  }
  await expectDocumented('signOut', await client.signOut({ customerSession: session }));
  await expectDocumented('requestPasswordReset', await client.requestPasswordReset({ body: { email } }));
  await expectDocumented(
    'resetPassword',
    await client.resetPassword({ body: { token: 'not-a-real-token', password: 'New-Password-2' } }),
  );
  await expectDocumented('verifyEmail', await client.verifyEmail({ body: { token: 'not-a-real-token' } }));

  // Refusal paths
  const deniedClient = createStorefrontClient({
    baseUrl: 'https://shop-api.example.test',
    publishableKey: 'pk_wrong_key',
    origin: ORIGIN,
    fetch: kernelFetch,
  });
  await expectDocumented('listProducts', await deniedClient.listProducts({ limit: 1 }));
  const cart3 = await client.createCart({ body: { currency: 'INR', country: 'US' } });
  assert.equal(cart3.ok, true);
  await expectDocumented(
    'startCheckout',
    await client.startCheckout({
      idempotencyKey: `nocon-${randomBytes(4).toString('hex')}`,
      body: { cart_id: cart3.body.id, payment: { provider: 'manual' } },
    }),
  );
  await expectDocumented('createCart', await client.createCart({ body: { currency: 'ZZZ', country: 'US' } }));

  const documented = Object.values(spec.paths ?? {})
    .flatMap((methods) => Object.values(methods ?? {}))
    .filter((op) => op && typeof op === 'object' && op.operationId)
    .map((op) => op.operationId);
  for (const operationId of documented) {
    const exercised = seen.has(operationId);
    const skipped = NOT_EXERCISED.has(operationId);
    assert.ok(exercised || skipped, `${operationId} was neither exercised nor listed as not exercised`);
    assert.equal(exercised && skipped, false, `${operationId} must not be both exercised and not exercised`);
  }
});
