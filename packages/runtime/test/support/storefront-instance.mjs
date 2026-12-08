// @ts-nocheck
// Boots a real kernel on PostgreSQL with fake storefront data, for a browser that talks to it over HTTP.
import { randomBytes } from 'node:crypto';
import { bootCommerce, seedManualShipping, skipPg } from '../setup/commerce.mjs';

export { skipPg };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Refuses any database that is not on this machine, so the helper can never write fake rows into a shared one. */
export function assertLoopbackDatabase(url = process.env.PG_TEST_URL ?? '') {
  let host;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error('PG_TEST_URL must be a PostgreSQL URL on this machine');
  }
  if (!LOOPBACK.has(host)) throw new Error(`PG_TEST_URL host ${host} is not a loopback address; refusing to seed`);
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

async function must(commerce, method, route, body, expected, headers) {
  const answer = await commerce.call(method, route, { body, ...(headers ? { headers } : {}) });
  if (!expected.includes(answer.status)) {
    throw new Error(`${method} ${route} answered ${answer.status}: ${await answer.clone().text()}`);
  }
  return answer.json();
}

async function product(commerce, { title, handle, price, variants, available, stock, collectionIds }) {
  const created = await must(
    commerce,
    'POST',
    '/plugins/catalog/products',
    {
      title,
      handle,
      price_min_minor: price,
      available: true,
      status: 'published',
      variants: variants.map((variant) => ({
        sku: variant.sku,
        weight_grams: 250,
        tax_class: 'standard',
        ...(variant.options ? { options: variant.options } : {}),
      })),
    },
    [201],
  );
  for (const variant of created.variants) {
    await must(
      commerce,
      'PUT',
      '/plugins/pricing/prices',
      { variant_id: variant.id, currency: 'INR', amount: price },
      [200, 201],
    );
    await must(
      commerce,
      'PUT',
      '/plugins/inventory/levels',
      {
        variant_id: variant.id,
        location_id: 'main',
        available: available ? stock : 0,
        manage_inventory: true,
        allow_backorder: false,
      },
      [200, 201],
    );
  }
  if (collectionIds?.length) {
    await must(
      commerce,
      'PUT',
      `/plugins/catalog/products/${created.id}/links`,
      { collection_ids: collectionIds, category_ids: [], tag_ids: [] },
      [200],
    );
  }
  return created;
}

/**
 * @param {import('node:test').TestContext} t
 * @param {{ siteOrigin: string }} options  the exact origin the starter is served from, for example http://127.0.0.1:3100
 */
export async function startSeededInstance(t, { siteOrigin }) {
  if (skipPg) throw new Error(typeof skipPg === 'string' ? skipPg : 'PostgreSQL is not available');
  assertLoopbackDatabase();
  const origin = new URL(siteOrigin).origin;
  if (origin !== siteOrigin) throw new Error('siteOrigin must be an origin with no path');

  const commerce = await bootCommerce(t);
  const scope = commerce.scope();
  const scoped = { tenantId: scope.tenant, storeId: scope.store };

  await commerce.setSetting('catalog', 'default_status', 'published', scoped);
  await commerce.setSetting('orders', 'capture_mode', 'manual', scoped);
  await commerce.setSetting('orders', 'policy_version', '2026-01', scoped);
  await commerce.setSetting('orders', 'terms_url', 'https://shop.example.test/terms', scoped);
  await commerce.setSetting('orders', 'privacy_url', 'https://shop.example.test/privacy', scoped);
  await commerce.setSetting('orders', 'marketing_consent_enabled', true, scoped);
  await commerce.setSetting('customer-accounts', 'storefront_base_url', origin, scoped);
  await commerce.setSetting('customer-accounts', 'email_verification_enabled', false, scoped);
  await defineOrderSeries(commerce);

  const collection = await must(
    commerce,
    'POST',
    '/plugins/catalog/collections',
    { name: 'Kitchen', handle: 'kitchen' },
    [201],
  );
  const suffix = randomBytes(2).toString('hex');
  const mug = await product(commerce, {
    title: 'Example Mug',
    handle: 'example-mug',
    price: '129900',
    variants: [{ sku: `MUG-${suffix}` }],
    available: true,
    stock: 25,
    collectionIds: [collection.id],
  });
  const shirt = await product(commerce, {
    title: 'Example Shirt',
    handle: 'example-shirt',
    price: '89900',
    variants: [
      { sku: `SHIRT-S-${suffix}`, options: { Size: 'S' } },
      { sku: `SHIRT-M-${suffix}`, options: { Size: 'M' } },
    ],
    available: true,
    stock: 10,
    collectionIds: [collection.id],
  });
  await product(commerce, {
    title: 'Example Poster',
    handle: 'example-poster',
    price: '49900',
    variants: [{ sku: `POSTER-${suffix}` }],
    available: false,
    stock: 0,
  });

  const { zoneId } = await seedManualShipping(commerce, {
    countries: ['IN'],
    currency: 'INR',
    amount: '5000',
    label: 'Standard',
    estimated_days: 5,
  });
  await must(
    commerce,
    'PUT',
    '/plugins/shipping-manual/options',
    {
      zone_id: zoneId,
      type: 'flat',
      label: 'Express',
      currency: 'INR',
      amount: '15000',
      estimated_days: 2,
    },
    [200, 201],
  );

  await must(
    commerce,
    'POST',
    '/plugins/promotions/codes',
    { code: 'WELCOME10', type: 'percentage', value: 1000, label: 'Welcome' },
    [201],
    { 'Idempotency-Key': `promo-${suffix}` },
  );

  // An empty route list allows every storefront route, including core:payment-origins.
  const key = await must(
    commerce,
    'POST',
    '/api/keys/publishable',
    {
      tenant_id: scope.tenant,
      store_id: scope.store,
      allowed_origins: [origin],
      allowed_routes: [],
    },
    [201],
    { 'Idempotency-Key': `pk-${suffix}` },
  );

  return {
    apiUrl: `http://127.0.0.1:${commerce.h.kernel.address.port}`,
    publishableKey: key.key,
    siteOrigin: origin,
    handles: { mug: 'example-mug', shirt: 'example-shirt', soldOut: 'example-poster', collection: 'kitchen' },
    promotionCode: 'WELCOME10',
    shirtVariantIds: shirt.variants.map((variant) => variant.id),
    mugVariantId: mug.variants[0].id,
    // bootCommerce registers its own cleanup with `t`, so this only exists to match the documented return shape.
    cleanup: async () => {},
  };
}
