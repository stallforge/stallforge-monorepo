import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPublicFields } from '../../src/http/public-fields.mjs';
import { FORBIDDEN_MESSAGE } from '../../src/http/publishable.mjs';
import { bootCommerce, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';
const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const ORIGIN = 'https://shop.example';
const OTHER_ORIGIN = 'https://evil.example';

const ALLOW = {
  catalog: path.join(monorepoRoot, 'plugins/catalog/public-fields.json'),
  cart: path.join(monorepoRoot, 'plugins/cart/public-fields.json'),
  orders: path.join(monorepoRoot, 'plugins/orders/public-fields.json'),
};

function assertAllowListed(body, allowFile) {
  assert.ok(fs.existsSync(allowFile), `missing allow-list ${allowFile}`);
  const apply = loadPublicFields(allowFile);
  const cut = apply(body);
  assert.deepEqual(body, cut, `response has fields outside ${path.relative(monorepoRoot, allowFile)}`);
}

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

async function createPublishableKey(commerce, { tenant, store, origins, routes = [] }) {
  const created = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pk-${randomBytes(4).toString('hex')}` },
    body: {
      tenant_id: tenant,
      store_id: store,
      allowed_origins: origins,
      allowed_routes: routes,
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  return created.json();
}

/** Browser-style call: publishable key and Origin only (no staff bearer). */
function browserCall(commerce, method, routePath, { key, origin = ORIGIN, body, headers = {} } = {}) {
  return commerce.h.call(method, routePath, {
    body,
    headers: {
      Origin: origin,
      ...(key ? { 'X-Publishable-Key': key } : {}),
      ...headers,
    },
  });
}

test('public API: browser storefront flow, denials and allow-lists on PostgreSQL', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const commerce = await bootCommerce(t);
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');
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

  const otherStoreId = `store_${randomBytes(6).toString('hex')}`;
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
    [otherStoreId, scope.tenant, 'Second store', 'active', new Date().toISOString()],
  );

  const keyA = await createPublishableKey(commerce, {
    tenant: scope.tenant,
    store: scope.store,
    origins: [ORIGIN],
    routes: [],
  });
  const keyB = await createPublishableKey(commerce, {
    tenant: scope.tenant,
    store: otherStoreId,
    origins: [ORIGIN],
    routes: [],
  });
  const keyLimited = await createPublishableKey(commerce, {
    tenant: scope.tenant,
    store: scope.store,
    origins: [ORIGIN],
    routes: ['catalog:listStoreProducts'],
  });

  const sku = `PUB-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Public Widget',
      handle: `public-${randomBytes(3).toString('hex')}`,
      price_min_minor: '1999',
      available: true,
      status: 'published',
      variants: [{ sku, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;
  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '1999' },
  });
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 5,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  const { optionId } = await seedManualShipping(commerce, {
    label: 'US Flat',
    amount: '599',
    currency: 'USD',
    estimated_days: 3,
    countries: ['US'],
  });

  const listed = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', {
    key: keyA.key,
  });
  assert.equal(listed.status, 200, await listed.clone().text());
  const listedBody = await listed.json();
  assertAllowListed(listedBody, ALLOW.catalog);
  assert.ok(listedBody.items.some((item) => item.id === product.id));

  const got = await browserCall(commerce, 'GET', `/plugins/catalog/store/products/${product.id}`, {
    key: keyA.key,
  });
  assert.equal(got.status, 200, await got.clone().text());
  assertAllowListed(await got.json(), ALLOW.catalog);

  const cartRes = await browserCall(commerce, 'POST', '/plugins/cart/store/carts', {
    key: keyA.key,
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartToken = cartRes.headers.get('x-cart-token');
  assert.equal(typeof cartToken, 'string');
  const cartBody = await cartRes.json();
  assertAllowListed(cartBody, ALLOW.cart);
  const cartId = cartBody.id;

  const lined = await browserCall(commerce, 'PUT', `/plugins/cart/store/carts/${cartId}/lines/${variantId}`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
    body: { quantity: 1 },
  });
  assert.equal(lined.status, 200, await lined.clone().text());
  assertAllowListed(await lined.json(), ALLOW.cart);

  await browserCall(commerce, 'PUT', `/plugins/cart/store/carts/${cartId}/addresses`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
    body: {
      email: 'buyer@example.com',
      shipping_address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main St',
        city: 'Sacramento',
        region: 'US-CA',
        postal_code: '95814',
        country: 'US',
      },
      billing_address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main St',
        city: 'Sacramento',
        region: 'US-CA',
        postal_code: '95814',
        country: 'US',
      },
    },
  });

  const options = await browserCall(commerce, 'GET', `/plugins/cart/store/carts/${cartId}/shipping-options`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
  });
  assert.equal(options.status, 200, await options.clone().text());
  assertAllowListed(await options.json(), ALLOW.cart);

  const shipped = await browserCall(commerce, 'PUT', `/plugins/cart/store/carts/${cartId}/shipping`, {
    key: keyA.key,
    headers: { 'X-Cart-Token': cartToken },
    body: { option_id: optionId },
  });
  assert.equal(shipped.status, 200, await shipped.clone().text());
  assertAllowListed(await shipped.json(), ALLOW.cart);

  const checkoutKey = `pub-chk-${randomBytes(4).toString('hex')}`;
  const checkout = await browserCall(commerce, 'POST', '/plugins/orders/store/checkout', {
    key: keyA.key,
    headers: { 'Idempotency-Key': checkoutKey },
    body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(checkout.status, 201, await checkout.clone().text());
  const order = await checkout.json();
  assertAllowListed(order, ALLOW.orders);
  assert.equal(typeof order.number, 'string');
  assert.equal(order.email, undefined);
  assert.equal(order.lines, undefined);

  const lookup = await browserCall(commerce, 'POST', '/plugins/orders/store/lookup', {
    key: keyA.key,
    body: { number: order.number, email: 'buyer@example.com' },
  });
  assert.equal(lookup.status, 200, await lookup.clone().text());
  const looked = await lookup.json();
  assertAllowListed(looked, ALLOW.orders);
  assert.equal(looked.id, order.id);
  assert.equal(looked.email, undefined);

  async function expectForbidden(label, run) {
    const response = await run();
    assert.equal(response.status, 403, `${label}: ${await response.clone().text()}`);
    const body = await response.json();
    assert.equal(body.error.code, 'forbidden');
    assert.equal(body.error.message, FORBIDDEN_MESSAGE);
  }

  await expectForbidden('wrong origin', () =>
    browserCall(commerce, 'GET', '/plugins/catalog/store/products', {
      key: keyA.key,
      origin: OTHER_ORIGIN,
    }),
  );
  await expectForbidden('missing key', () => browserCall(commerce, 'GET', '/plugins/catalog/store/products', {}));

  const revoked = await commerce.call('POST', `/api/keys/publishable/${keyA.id}/revoke`, {
    headers: { 'Idempotency-Key': `rev-${randomBytes(3).toString('hex')}` },
    body: {},
  });
  assert.equal(revoked.status, 204, await revoked.clone().text());
  await expectForbidden('revoked key', () =>
    browserCall(commerce, 'GET', '/plugins/catalog/store/products', { key: keyA.key }),
  );

  await expectForbidden('route outside allowed_routes', () =>
    browserCall(commerce, 'POST', '/plugins/orders/store/lookup', {
      key: keyLimited.key,
      body: { number: order.number, email: 'buyer@example.com' },
    }),
  );

  const staffWithPublishable = await browserCall(commerce, 'GET', `/plugins/orders/orders/${order.id}`, {
    key: keyLimited.key,
  });
  assert.notEqual(staffWithPublishable.status, 200);
  assert.ok(
    staffWithPublishable.status === 401 || staffWithPublishable.status === 403,
    `staff route with publishable key must be refused, got ${staffWithPublishable.status}`,
  );

  const foreignList = await browserCall(commerce, 'GET', '/plugins/catalog/store/products', {
    key: keyB.key,
  });
  assert.equal(foreignList.status, 200, await foreignList.clone().text());
  const foreignBody = await foreignList.json();
  assertAllowListed(foreignBody, ALLOW.catalog);
  assert.equal(
    foreignBody.items.some((item) => item.id === product.id),
    false,
    'second store key must not see the first store catalog',
  );
});
