import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { runScoped } from '../../src/tenancy/scope.mjs';
import { freshTarget } from '../cutover/helpers.mjs';
import { bootCommerce, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

/** Minimal valid 1x1 PNG so the media sniffer accepts the upload. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function portOf(commerce) {
  return commerce.h.kernel.address.port;
}

function uploadMedia(commerce, token, bytes, extraHeaders = {}) {
  return fetch(`http://127.0.0.1:${portOf(commerce)}/media/uploads`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/octet-stream',
      ...extraHeaders,
    },
    body: bytes,
  });
}

function embedGet(commerce, fileId, host) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: portOf(commerce),
        path: `/media/files/${fileId}`,
        method: 'GET',
        headers: { Host: host },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function readJson(response, label) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} expected JSON (${response.status}): ${text}`, { cause: error });
  }
}

function makeTenantCall(commerce, token) {
  return (method, routePath, { body, headers = {} } = {}) =>
    commerce.h.call(method, routePath, { token, body, headers });
}

function makeBrowserCall(commerce, { key, origin }) {
  return (method, routePath, { body, headers = {} } = {}) =>
    commerce.h.call(method, routePath, {
      body,
      headers: {
        Origin: origin,
        'X-Publishable-Key': key,
        ...headers,
      },
    });
}

async function defineOrderSeries(commerce, scope) {
  const numbers = commerce.h.kernel.services.numbers;
  for (const def of [
    { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
    { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
  ]) {
    await numbers.transaction(scope, (tx) => numbers.define(tx, scope, def));
  }
}

async function drainRelay(commerce) {
  const relay = commerce.h.kernel.services.relay;
  for (let i = 0; i < 20; i += 1) {
    const out = await relay.tick();
    const pending = await commerce.h.kernel.store.get(
      "SELECT COUNT(*) AS n FROM event_outbox WHERE status = 'pending'",
      [],
    );
    if ((out?.delivered ?? 0) === 0 && (out?.failed ?? 0) === 0 && Number(pending?.n ?? 0) === 0) break;
  }
}

/** A kernel clock the test moves by hand, so the rate limiter refills without real waiting. */
function createManualClock(start = Date.now()) {
  let now = start;
  return {
    clock: () => new Date(now),
    advance: (ms) => {
      now += ms;
    },
  };
}

/** Time the strict publishable limit needs to refill its one token, plus a margin. */
const LIMIT_REFILL_MS = 1100;

async function runTenantRound(commerce, cfg, round, manualClock) {
  const callStaff = makeTenantCall(commerce, cfg.secretToken);
  const callPublic = makeBrowserCall(commerce, { key: cfg.publishableKey, origin: cfg.origin });
  const region = round === 'parallel' ? 'US-CA' : 'US-NY';
  const sharedHandle = `shared-${round}-widget`;
  const sharedSku = `SHARED-${round.toUpperCase()}-SKU`;
  const expectedOrderNumber = round === 'parallel' ? 'TEST-000001' : 'TEST-000002';
  const email = `${cfg.emailLocal}+${round}@${cfg.emailDomain}`;
  const checkoutKey = `shared-${round}-checkout`;
  const captureKey = `shared-${round}-capture`;
  const refundKey = `shared-${round}-refund`;

  // 1. Media upload and host-scoped file check.
  const uploaded = await uploadMedia(commerce, cfg.secretToken, PNG);
  assert.equal(uploaded.status, 201, `${cfg.label} ${round} upload: ${await uploaded.clone().text()}`);
  const file = await uploaded.json();
  assert.equal(file.content_type, 'image/png');

  const servedOwn = await embedGet(commerce, file.id, cfg.host);
  assert.equal(servedOwn.status, 200);
  assert.deepEqual(servedOwn.body, PNG);

  // 2. Product (shared handle and SKU across both tenants).
  const prodRes = await callStaff('POST', '/plugins/catalog/products', {
    body: {
      title: `${cfg.marker} ${round} Widget`,
      handle: sharedHandle,
      price_min_minor: cfg.priceAmount,
      available: true,
      images: [file.id],
      variants: [{ sku: sharedSku, weight_grams: 200, tax_class: 'standard' }],
    },
  });
  assert.equal(prodRes.status, 201, `${cfg.label} ${round} product: ${await prodRes.clone().text()}`);
  const product = await prodRes.json();
  const variantId = product.variants[0].id;

  // 3. Pricing.
  const priceRes = await callStaff('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: cfg.priceAmount },
  });
  assert.ok(
    priceRes.status === 200 || priceRes.status === 201,
    `${cfg.label} ${round} price: ${await priceRes.clone().text()}`,
  );

  // 4. Inventory.
  const invRes = await callStaff('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: 10,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(
    invRes.status === 200 || invRes.status === 201,
    `${cfg.label} ${round} inventory: ${await invRes.clone().text()}`,
  );

  // 5. Shipping zone & flat option.
  const zoneRes = await callStaff('PUT', '/plugins/shipping-manual/zones', {
    body: {
      name: `${cfg.marker} Zone ${round}`,
      countries: ['US'],
      regions: [region],
    },
  });
  assert.equal(zoneRes.status, 201, `${cfg.label} ${round} zone: ${await zoneRes.clone().text()}`);
  const zone = await zoneRes.json();

  const optRes = await callStaff('PUT', '/plugins/shipping-manual/options', {
    body: {
      zone_id: zone.id,
      type: 'flat',
      label: `${cfg.shippingLabel} ${round}`,
      amount: cfg.shippingAmount,
      currency: 'USD',
      estimated_days: 3,
    },
  });
  assert.equal(optRes.status, 201, `${cfg.label} ${round} option: ${await optRes.clone().text()}`);
  const option = await optRes.json();

  // 6. Tax rate.
  const taxRes = await callStaff('PUT', '/plugins/tax-manual/rates', {
    body: {
      country: 'US',
      region,
      tax_class: 'standard',
      rate_bps: cfg.taxBps,
      name: `${cfg.marker} ${region} Tax`,
      active: true,
    },
  });
  assert.equal(taxRes.status, 201, `${cfg.label} ${round} tax: ${await taxRes.clone().text()}`);
  const taxRate = await taxRes.json();

  // 7. Public catalog read via publishable key.
  const pubList = await callPublic('GET', '/plugins/catalog/store/products');
  assert.equal(pubList.status, 200, `${cfg.label} ${round} public list: ${await pubList.clone().text()}`);
  const pubListBody = await pubList.json();
  assert.ok(pubListBody.items.some((item) => item.id === product.id && item.title.includes(cfg.marker)));

  const pubSingle = await callPublic('GET', `/plugins/catalog/store/products/${product.id}`);
  assert.equal(pubSingle.status, 200, `${cfg.label} ${round} public get: ${await pubSingle.clone().text()}`);
  assert.equal((await pubSingle.json()).title, `${cfg.marker} ${round} Widget`);

  // 8. Customer.
  const custRes = await callStaff('POST', '/plugins/customers/customers', {
    body: {
      email,
      first_name: cfg.firstName,
      last_name: cfg.marker,
    },
  });
  assert.equal(custRes.status, 201, `${cfg.label} ${round} customer: ${await custRes.clone().text()}`);
  const customer = await custRes.json();

  // 9. Storefront cart + line + addresses + shipping + checkout with shared Idempotency-Key.
  const cartRes = await callPublic('POST', '/plugins/cart/store/carts', {
    body: { currency: 'USD', country: 'US', region },
  });
  assert.equal(cartRes.status, 201, `${cfg.label} ${round} cart: ${await cartRes.clone().text()}`);
  const cartToken = cartRes.headers.get('x-cart-token');
  assert.equal(typeof cartToken, 'string');
  const cart = await cartRes.json();

  const lineRes = await callPublic('PUT', `/plugins/cart/store/carts/${cart.id}/lines/${variantId}`, {
    headers: { 'X-Cart-Token': cartToken },
    body: { quantity: 2 },
  });
  assert.equal(lineRes.status, 200, `${cfg.label} ${round} cart line: ${await lineRes.clone().text()}`);

  const address = {
    first_name: cfg.firstName,
    last_name: cfg.marker,
    line1: `${round === 'parallel' ? 10 : 20} ${cfg.marker} Way`,
    city: 'Testville',
    region,
    postal_code: '95814',
    country: 'US',
  };
  const addrRes = await callPublic('PUT', `/plugins/cart/store/carts/${cart.id}/addresses`, {
    headers: { 'X-Cart-Token': cartToken },
    body: {
      email,
      shipping_address: address,
      billing_address: address,
    },
  });
  assert.equal(addrRes.status, 200, `${cfg.label} ${round} cart addresses: ${await addrRes.clone().text()}`);

  const shipOptsRes = await callPublic('GET', `/plugins/cart/store/carts/${cart.id}/shipping-options`, {
    headers: { 'X-Cart-Token': cartToken },
  });
  assert.equal(shipOptsRes.status, 200);
  const shipOptsBody = await shipOptsRes.json();
  assert.ok(shipOptsBody.options.every((opt) => opt.label.includes(cfg.shippingLabel)));
  assert.ok(shipOptsBody.options.some((opt) => opt.rate_id === option.id));

  const setShipRes = await callPublic('PUT', `/plugins/cart/store/carts/${cart.id}/shipping`, {
    headers: { 'X-Cart-Token': cartToken },
    body: { option_id: option.id },
  });
  assert.equal(setShipRes.status, 200, `${cfg.label} ${round} cart shipping: ${await setShipRes.clone().text()}`);

  // The strict checkout limit holds one token per second. Move the clock so the previous checkout's token is back.
  manualClock.advance(LIMIT_REFILL_MS);
  const checkoutRes = await callPublic('POST', '/plugins/orders/store/checkout', {
    headers: { 'Idempotency-Key': checkoutKey },
    body: { cart_id: cart.id, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(checkoutRes.status, 201, `${cfg.label} ${round} checkout: ${await checkoutRes.clone().text()}`);
  const pubOrder = await checkoutRes.json();
  assert.equal(pubOrder.number, expectedOrderNumber);

  // A second checkout inside the same second is refused: this pins the strict limit itself. Only the sequential
  // round checks it, because in the parallel round the other tenant moves the shared clock at any moment.
  if (round === 'sequential') {
    const limitedRes = await callPublic('POST', '/plugins/orders/store/checkout', {
      headers: { 'Idempotency-Key': checkoutKey },
      body: { cart_id: cart.id, payment: { provider: 'payment-manual', token: 'test' } },
    });
    assert.equal(limitedRes.status, 429, `${cfg.label} ${round} checkout inside the same second`);
    assert.equal(limitedRes.headers.get('retry-after'), '1');
  }

  // Replay checkout with identical Idempotency-Key (after 1 req/sec publishable limit refills) must replay own order and keep CORS header.
  manualClock.advance(LIMIT_REFILL_MS);
  const replayRes = await callPublic('POST', '/plugins/orders/store/checkout', {
    headers: { 'Idempotency-Key': checkoutKey },
    body: { cart_id: cart.id, payment: { provider: 'payment-manual', token: 'test' } },
  });
  assert.equal(replayRes.status, 201);
  assert.equal(replayRes.headers.get('idempotent-replayed'), 'true');
  assert.equal(replayRes.headers.get('access-control-allow-origin'), cfg.origin);
  assert.equal((await replayRes.json()).id, pubOrder.id);

  // Guest order lookup.
  const lookupRes = await callPublic('POST', '/plugins/orders/store/lookup', {
    body: { number: pubOrder.number, email },
  });
  assert.equal(lookupRes.status, 200, `${cfg.label} ${round} lookup: ${await lookupRes.clone().text()}`);
  assert.equal((await lookupRes.json()).id, pubOrder.id);

  // Staff read + capture (when manual) + partial refund so payment ledger & inbound_events exercise both tenants.
  const staffOrderRes = await callStaff('GET', `/plugins/orders/orders/${pubOrder.id}`);
  assert.equal(staffOrderRes.status, 200, `${cfg.label} ${round} staff order: ${await staffOrderRes.clone().text()}`);
  const staffOrder = await staffOrderRes.json();
  const expectedInitialPaymentState = cfg.captureMode === 'manual' ? 'authorized' : 'captured';
  assert.equal(staffOrder.payment_state, expectedInitialPaymentState);
  assert.equal(staffOrder.lines[0].sku, sharedSku);

  if (cfg.captureMode === 'manual') {
    const capRes = await callStaff('POST', `/plugins/orders/orders/${pubOrder.id}/capture`, {
      headers: { 'Idempotency-Key': captureKey },
      body: {},
    });
    assert.equal(capRes.status, 200, `${cfg.label} ${round} capture: ${await capRes.clone().text()}`);
    assert.equal((await capRes.json()).order.payment_state, 'captured');
  }

  const refundRes = await callStaff('POST', `/plugins/orders/orders/${pubOrder.id}/refund`, {
    headers: { 'Idempotency-Key': refundKey },
    body: { amount: '500' },
  });
  assert.equal(refundRes.status, 200, `${cfg.label} ${round} refund: ${await refundRes.clone().text()}`);
  assert.equal((await refundRes.json()).order.payment_state, 'partially_refunded');

  // Fulfillment shipment and local notification inside tenant scope.
  const shipment = await commerce.h.kernel.services.scopeResolver.run(cfg.scope, () =>
    commerce.h.kernel.loader.host.slots.call(null, 'call', [
      {
        slot: 'fulfillment',
        provider: 'shipping-manual',
        handler: 'createShipment',
        input: {
          order_id: pubOrder.id,
          rate_id: option.id,
          destination: { country: 'US', region, postal_code: '95814' },
          items: [{ sku: sharedSku, quantity: 2 }],
        },
      },
    ]),
  );
  assert.equal(shipment.status, 'created');

  const notification = await commerce.h.kernel.services.scopeResolver.run(cfg.scope, () =>
    commerce.h.kernel.loader.host.slots.call(null, 'call', [
      {
        slot: 'notification',
        channel: 'feed',
        handler: 'send',
        input: {
          channel: 'feed',
          to: email,
          subject: `${cfg.marker} ${round} Order ${pubOrder.number}`,
          body_text: `Order ${pubOrder.number} placed for ${cfg.marker}`,
        },
      },
    ]),
  );
  assert.equal(notification.status, 'delivered');

  // Inbound event dedupe with the same event id across tenants must remain isolated per store.
  const inboundId = `shared-${round}-inbound`;
  const firstInbound = await commerce.h.kernel.services.scopeResolver.run(cfg.scope, () =>
    commerce.h.kernel.services.inbound.once('payment-manual', inboundId),
  );
  assert.equal(firstInbound.first, true);
  const dupInbound = await commerce.h.kernel.services.scopeResolver.run(cfg.scope, () =>
    commerce.h.kernel.services.inbound.once('payment-manual', inboundId),
  );
  assert.equal(dupInbound.first, false);

  return {
    file,
    product,
    variantId,
    zone,
    option,
    taxRate,
    customer,
    cart,
    order: staffOrder,
    shipment,
    notification,
    email,
  };
}

test('two-tenant commerce: parallel and sequential core flows on PostgreSQL with strict leak detector', {
  skip: skipPg || !BUNDLE,
}, async (t) => {
  const target = await freshTarget(t);
  const manualClock = createManualClock();
  const commerce = await bootCommerce(t, { database: target, clock: manualClock.clock });
  assert.equal(commerce.h.kernel.stage.current(), 'commerce');

  const inspector = await target.openTarget();
  t.after(() => inspector.close());
  const runtimeStore = await inspector.openRuntimeStore();
  t.after(() => runtimeStore.close());
  const ownerStore = inspector.ownerStore;

  const scopeA = commerce.scope();
  const scopeB = {
    tenant: `ten_beta_${randomBytes(3).toString('hex')}`,
    store: `sto_beta_${randomBytes(3).toString('hex')}`,
  };
  const now = new Date().toISOString();

  await commerce.h.kernel.store.run(
    `INSERT INTO tenants (id, name, status, default_marker, created_at) VALUES (?, ?, 'active', NULL, ?)`,
    [scopeB.tenant, 'Tenant Beta', now],
  );
  await commerce.h.kernel.store.run(
    `INSERT INTO stores (id, tenant_id, name, status, default_marker, created_at) VALUES (?, ?, 'Beta Flagship', 'active', 'default', ?)`,
    [scopeB.store, scopeB.tenant, now],
  );

  const hostA = 'tenant-a.example';
  const hostB = 'tenant-b.example';
  await commerce.h.kernel.store.run(
    `INSERT INTO store_hosts (host, for_tenant, for_store, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)`,
    [hostA, scopeA.tenant, scopeA.store, now, hostB, scopeB.tenant, scopeB.store, now],
  );

  await defineOrderSeries(commerce, scopeA);
  await defineOrderSeries(commerce, scopeB);

  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scopeA.tenant,
    storeId: scopeA.store,
  });
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scopeB.tenant,
    storeId: scopeB.store,
  });
  await commerce.setSetting('orders', 'mode', 'test', { tenantId: scopeA.tenant, storeId: scopeA.store });
  await commerce.setSetting('orders', 'mode', 'test', { tenantId: scopeB.tenant, storeId: scopeB.store });
  await commerce.setSetting('orders', 'capture_mode', 'manual', { tenantId: scopeA.tenant, storeId: scopeA.store });
  await commerce.setSetting('orders', 'capture_mode', 'automatic', { tenantId: scopeB.tenant, storeId: scopeB.store });

  // Create a single store-scoped commerce role and bind separate store-scoped secret API keys.
  const merchantRole = await commerce.h.kernel.store.transaction((tx) =>
    commerce.h.kernel.rbac.roles.create(tx, {
      name: 'store-merchant',
      description: 'Store-level commerce management',
      policies: [
        'catalog:read',
        'catalog:write',
        'pricing:write',
        'inventory:read',
        'inventory:write',
        'shipping:read',
        'shipping:write',
        'tax:read',
        'tax:write',
        'customers:read',
        'customers:write',
        'cart:read',
        'cart:write',
        'orders:read',
        'orders:write',
        'notifications:read',
        'media:write',
      ],
      actor: { id: commerce.admin.id, type: 'staff', superuser: true },
      requestId: 'seed-two-tenant-role',
    }),
  );

  const skARes = await commerce.call('POST', '/api/keys/secret', {
    headers: { 'Idempotency-Key': `ska-${randomBytes(4).toString('hex')}` },
    body: {
      name: 'Tenant A Merchant Key',
      tenant_id: scopeA.tenant,
      store_id: scopeA.store,
      role_ids: [merchantRole.id],
    },
  });
  assert.equal(skARes.status, 201, await skARes.clone().text());
  const skA = await skARes.json();

  const skBRes = await commerce.call('POST', '/api/keys/secret', {
    headers: { 'Idempotency-Key': `skb-${randomBytes(4).toString('hex')}` },
    body: {
      name: 'Tenant B Merchant Key',
      tenant_id: scopeB.tenant,
      store_id: scopeB.store,
      role_ids: [merchantRole.id],
    },
  });
  assert.equal(skBRes.status, 201, await skBRes.clone().text());
  const skB = await skBRes.json();

  const pkARes = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pka-${randomBytes(4).toString('hex')}` },
    body: {
      tenant_id: scopeA.tenant,
      store_id: scopeA.store,
      allowed_origins: ['https://tenant-a.example'],
      allowed_routes: [],
    },
  });
  assert.equal(pkARes.status, 201, await pkARes.clone().text());
  const pkA = await pkARes.json();

  const pkBRes = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pkb-${randomBytes(4).toString('hex')}` },
    body: {
      tenant_id: scopeB.tenant,
      store_id: scopeB.store,
      allowed_origins: ['https://tenant-b.example'],
      allowed_routes: [],
    },
  });
  assert.equal(pkBRes.status, 201, await pkBRes.clone().text());
  const pkB = await pkBRes.json();

  const tenantA = {
    label: 'Tenant A',
    scope: scopeA,
    secretToken: skA.token,
    publishableKey: pkA.key,
    origin: 'https://tenant-a.example',
    host: hostA,
    marker: 'TENANT_A_MARKER',
    firstName: 'Alice',
    emailLocal: 'alice',
    emailDomain: 'tenant-a.invalid',
    shippingLabel: 'Alpha Courier',
    shippingAmount: '400',
    priceAmount: '1500',
    taxBps: 500,
    captureMode: 'manual',
  };
  const tenantB = {
    label: 'Tenant B',
    scope: scopeB,
    secretToken: skB.token,
    publishableKey: pkB.key,
    origin: 'https://tenant-b.example',
    host: hostB,
    marker: 'TENANT_B_MARKER',
    firstName: 'Bob',
    emailLocal: 'bob',
    emailDomain: 'tenant-b.invalid',
    shippingLabel: 'Beta Courier',
    shippingAmount: '800',
    priceAmount: '2400',
    taxBps: 1200,
    captureMode: 'automatic',
  };

  // Auth & scope boundary checks prior to commerce traffic.
  const crossHeaderA = await commerce.h.call('GET', '/plugins/catalog/products', {
    token: tenantA.secretToken,
    headers: { 'X-Tenant-Id': scopeB.tenant, 'X-Store-Id': scopeB.store },
  });
  assert.equal(crossHeaderA.status, 403);

  const crossHeaderB = await commerce.h.call('GET', '/plugins/catalog/products', {
    token: tenantB.secretToken,
    headers: { 'X-Tenant-Id': scopeA.tenant, 'X-Store-Id': scopeA.store },
  });
  assert.equal(crossHeaderB.status, 403);

  const badStore = await commerce.call('GET', '/plugins/catalog/products', {
    headers: { 'X-Tenant-Id': scopeA.tenant, 'X-Store-Id': 'sto_missing_store' },
  });
  assert.equal(badStore.status, 404);

  // Run 1a: both tenants run simultaneously (parallel).
  const [parallelA, parallelB] = await Promise.all([
    runTenantRound(commerce, tenantA, 'parallel', manualClock),
    runTenantRound(commerce, tenantB, 'parallel', manualClock),
  ]);

  // Run 1b: both tenants run again one after the other (sequential).
  const seqA = await runTenantRound(commerce, tenantA, 'sequential', manualClock);
  const seqB = await runTenantRound(commerce, tenantB, 'sequential', manualClock);

  // Deliver all outbox events across both tenants and verify relay keeps scopes separate.
  await drainRelay(commerce);

  const roundsA = [parallelA, seqA];
  const roundsB = [parallelB, seqB];

  // Confirm identical order numbers, SKUs and handles across tenants produced distinct orders & amounts.
  assert.equal(parallelA.order.number, parallelB.order.number);
  assert.notEqual(parallelA.order.id, parallelB.order.id);
  assert.equal(seqA.order.number, seqB.order.number);
  assert.notEqual(seqA.order.id, seqB.order.id);
  assert.notEqual(parallelA.order.total, parallelB.order.total);

  // Run 2: HTTP cross-tenant visibility & refusal checks across staff, publishable and media routes.
  const staffA = makeTenantCall(commerce, tenantA.secretToken);
  const staffB = makeTenantCall(commerce, tenantB.secretToken);
  const pubCallA = makeBrowserCall(commerce, { key: tenantA.publishableKey, origin: tenantA.origin });
  const pubCallB = makeBrowserCall(commerce, { key: tenantB.publishableKey, origin: tenantB.origin });

  // Storefront lists and gets.
  const pubCatalogA = await readJson(await pubCallA('GET', '/plugins/catalog/store/products'), 'pubCatalogA');
  const pubCatalogB = await readJson(await pubCallB('GET', '/plugins/catalog/store/products'), 'pubCatalogB');
  assert.equal(pubCatalogA.items.length, 2);
  assert.equal(pubCatalogB.items.length, 2);
  assert.ok(pubCatalogA.items.every((item) => item.title.includes(tenantA.marker)));
  assert.ok(pubCatalogB.items.every((item) => item.title.includes(tenantB.marker)));

  assert.equal((await pubCallA('GET', `/plugins/catalog/store/products/${parallelB.product.id}`)).status, 404);
  assert.equal((await pubCallB('GET', `/plugins/catalog/store/products/${parallelA.product.id}`)).status, 404);
  manualClock.advance(LIMIT_REFILL_MS);
  assert.equal(
    (
      await pubCallA('POST', '/plugins/orders/store/lookup', {
        body: { number: parallelB.order.number, email: parallelB.email },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await pubCallB('POST', '/plugins/orders/store/lookup', {
        body: { number: parallelA.order.number, email: parallelA.email },
      })
    ).status,
    404,
  );

  // Staff list and get isolation.
  const staffCatalogA = await readJson(await staffA('GET', '/plugins/catalog/products'), 'staffCatalogA');
  const staffCatalogB = await readJson(await staffB('GET', '/plugins/catalog/products'), 'staffCatalogB');
  assert.equal(staffCatalogA.items.length, 2);
  assert.equal(staffCatalogB.items.length, 2);
  assert.ok(staffCatalogA.items.every((p) => p.title.includes(tenantA.marker)));
  assert.ok(staffCatalogB.items.every((p) => p.title.includes(tenantB.marker)));

  assert.equal((await staffA('GET', `/plugins/orders/orders/${parallelB.order.id}`)).status, 404);
  assert.equal((await staffB('GET', `/plugins/orders/orders/${parallelA.order.id}`)).status, 404);
  assert.equal((await staffA('GET', `/plugins/orders/orders/${parallelB.order.id}/payments`)).status, 404);
  assert.equal((await staffB('GET', `/plugins/orders/orders/${parallelA.order.id}/payments`)).status, 404);
  assert.equal((await staffA('GET', `/plugins/customers/customers/${parallelB.customer.id}`)).status, 404);
  assert.equal((await staffB('GET', `/plugins/customers/customers/${parallelA.customer.id}`)).status, 404);

  // Secret key from Tenant A with Tenant B headers on order GET -> 403.
  assert.equal(
    (
      await commerce.h.call('GET', `/plugins/orders/orders/${parallelB.order.id}`, {
        token: tenantA.secretToken,
        headers: { 'X-Tenant-Id': scopeB.tenant, 'X-Store-Id': scopeB.store },
      })
    ).status,
    403,
  );

  const customersA = await readJson(await staffA('GET', '/plugins/customers/customers'), 'customersA');
  const customersB = await readJson(await staffB('GET', '/plugins/customers/customers'), 'customersB');
  assert.equal(customersA.items.length, 2);
  assert.equal(customersB.items.length, 2);
  assert.ok(customersA.items.every((c) => c.email.endsWith(`@${tenantA.emailDomain}`)));
  assert.ok(customersB.items.every((c) => c.email.endsWith(`@${tenantB.emailDomain}`)));

  const feedA = await readJson(await staffA('GET', '/plugins/notification-local/feed'), 'feedA');
  const feedB = await readJson(await staffB('GET', '/plugins/notification-local/feed'), 'feedB');
  assert.equal(feedA.items.length, 2);
  assert.equal(feedB.items.length, 2);
  assert.ok(feedA.items.every((m) => m.to.endsWith(`@${tenantA.emailDomain}`)));
  assert.ok(feedB.items.every((m) => m.to.endsWith(`@${tenantB.emailDomain}`)));

  // Media cross-host isolation.
  for (const r of roundsB) {
    assert.equal((await embedGet(commerce, r.file.id, tenantA.host)).status, 404);
  }
  for (const r of roundsA) {
    assert.equal((await embedGet(commerce, r.file.id, tenantB.host)).status, 404);
  }

  // Leak 1 & Leak 2: Inspect EVERY physical plugin table (p_*) and every scoped core table via owner SQL and RLS.
  const pgTables = await ownerStore.all(
    `SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'p\\_%' ESCAPE '\\' ORDER BY tablename`,
    [],
  );
  const pluginTableNames = pgTables.map((row) => row.tablename);
  assert.ok(pluginTableNames.length > 0, 'leak detector must find physical plugin tables');

  // Every commerce domain required for alpha must have inspected tables.
  const requiredPluginTables = [
    'p_catalog__products',
    'p_catalog__variants',
    'p_catalog__product_prices',
    'p_pricing__prices',
    'p_inventory__levels',
    'p_inventory__reservations',
    'p_cart__carts',
    'p_cart__cart_lines',
    'p_orders__orders',
    'p_orders__order_lines',
    'p_orders__order_transitions',
    'p_orders__checkout_attempts',
    'p_orders__payments',
    'p_customers__customers',
    'p_shipping_manual__zones',
    'p_shipping_manual__options',
    'p_shipping_manual__shipments',
    'p_tax_manual__tax_classes',
    'p_tax_manual__tax_rates',
    'p_notification_local__messages',
    'p_payment_manual__sessions',
    'p_payment_manual__refunds',
  ];
  for (const requiredTable of requiredPluginTables) {
    assert.ok(pluginTableNames.includes(requiredTable), `missing required plugin table ${requiredTable}`);
  }

  // Expected row counts per tenant scope from the two completed rounds.
  // Tenant A uses manual capture (1 auth + 1 capture + 1 refund = 3 payments rows per order => 6 total);
  // Tenant B uses automatic capture (1 capture + 1 refund = 2 payments rows per order => 4 total).
  // Order events per order: Tenant A (placed + capture + refund => 3/order => 6), Tenant B (placed + refund => 2/order => 4).
  const expectedPluginCounts = {
    p_catalog__products: { a: 2, b: 2 },
    p_catalog__variants: { a: 2, b: 2 },
    p_catalog__product_prices: { a: 2, b: 2 },
    p_pricing__prices: { a: 2, b: 2 },
    p_inventory__locations: { a: 1, b: 1 },
    p_inventory__levels: { a: 2, b: 2 },
    p_inventory__movements: { a: 6, b: 6 },
    p_inventory__reservations: { a: 2, b: 2 },
    p_cart__carts: { a: 2, b: 2 },
    p_cart__cart_lines: { a: 2, b: 2 },
    p_orders__orders: { a: 2, b: 2 },
    p_orders__order_lines: { a: 2, b: 2 },
    p_orders__order_transitions: { a: 4, b: 4 },
    p_orders__order_changes: { a: 6, b: 6 },
    p_orders__checkout_attempts: { a: 2, b: 2 },
    p_orders__payments: { a: 6, b: 6 },
    p_customers__customers: { a: 2, b: 2 },
    p_shipping_manual__zones: { a: 2, b: 2 },
    p_shipping_manual__options: { a: 2, b: 2 },
    p_shipping_manual__shipments: { a: 2, b: 2 },
    p_tax_manual__tax_classes: { a: 1, b: 1 },
    p_tax_manual__tax_rates: { a: 2, b: 2 },
    p_notification_local__messages: { a: 2, b: 2 },
    p_notification_templates__notification_outbox: { a: 2, b: 2 },
    p_notification_templates__notification_templates: { a: 5, b: 5 },
    p_notification_templates__template_seed: { a: 1, b: 1 },
    p_payment_manual__sessions: { a: 2, b: 2 },
    p_payment_manual__refunds: { a: 2, b: 2 },
  };

  const allowedKeys = new Set([`${scopeA.tenant}\0${scopeA.store}`, `${scopeB.tenant}\0${scopeB.store}`]);
  for (const table of pluginTableNames) {
    const allRows = await ownerStore.all(`SELECT * FROM "${table}"`, []);
    let countA = 0;
    let countB = 0;
    const idsA = new Set();
    const idsB = new Set();

    for (const row of allRows) {
      assert.equal(typeof row.tenant_id, 'string', `${table}: tenant_id must be a string`);
      assert.equal(typeof row.store_id, 'string', `${table}: store_id must be a string`);
      assert.notEqual(row.tenant_id, 'platform', `${table}: row must not have platform tenant`);
      assert.notEqual(row.store_id, 'platform', `${table}: row must not have platform store`);
      const scopePair = `${row.tenant_id}\0${row.store_id}`;
      assert.ok(allowedKeys.has(scopePair), `${table}: unexpected scope ${row.tenant_id}/${row.store_id}`);

      if (row.tenant_id === scopeA.tenant && row.store_id === scopeA.store) {
        countA += 1;
        idsA.add(row.id);
      } else {
        countB += 1;
        idsB.add(row.id);
      }
    }

    for (const id of idsA) {
      assert.equal(idsB.has(id), false, `${table}: id ${id} appeared under both tenants`);
    }

    const expected = expectedPluginCounts[table] ?? { a: 0, b: 0 };
    assert.equal(
      countA,
      expected.a,
      `${table}: unexpected Tenant A row count (${JSON.stringify(allRows.filter((r) => r.tenant_id === scopeA.tenant).map((r) => ({ id: r.id, reason: r.reason, delta: r.delta, ref: r.ref })))})`,
    );
    assert.equal(
      countB,
      expected.b,
      `${table}: unexpected Tenant B row count (${JSON.stringify(allRows.filter((r) => r.tenant_id === scopeB.tenant).map((r) => ({ id: r.id, reason: r.reason, delta: r.delta, ref: r.ref })))})`,
    );

    // Verify PostgreSQL RLS view matches owner counts and contains zero foreign markers.
    const rlsA = await runScoped(runtimeStore, scopeA, (tx) => tx.all(`SELECT * FROM "${table}"`, []));
    const rlsB = await runScoped(runtimeStore, scopeB, (tx) => tx.all(`SELECT * FROM "${table}"`, []));
    assert.equal(rlsA.length, countA, `${table}: RLS count mismatch for Tenant A`);
    assert.equal(rlsB.length, countB, `${table}: RLS count mismatch for Tenant B`);
    assert.equal(JSON.stringify(rlsA).includes(tenantB.marker), false, `${table}: Tenant B marker leaked into A`);
    assert.equal(JSON.stringify(rlsB).includes(tenantA.marker), false, `${table}: Tenant A marker leaked into B`);
    assert.equal(JSON.stringify(rlsA).includes(tenantB.emailDomain), false, `${table}: Tenant B email leaked into A`);
    assert.equal(JSON.stringify(rlsB).includes(tenantA.emailDomain), false, `${table}: Tenant A email leaked into B`);
  }

  // Core scoped tables verification (files, numbers, inbound_events, idempotency_keys, outbox, publishable_keys, store_hosts).
  const assertCoreTable = async (table, { minA, minB, exactA, exactB, extraWhere = '1=1', idCol = 'id' } = {}) => {
    const rows = await ownerStore.all(`SELECT * FROM "${table}" WHERE ${extraWhere}`, []);
    let countA = 0;
    let countB = 0;
    const seenA = new Set();
    const seenB = new Set();
    for (const row of rows) {
      assert.equal(typeof row.tenant_id, 'string', `${table}: tenant_id missing`);
      assert.equal(typeof row.store_id, 'string', `${table}: store_id missing`);
      assert.notEqual(row.tenant_id, 'platform', `${table}: platform tenant row found`);
      assert.notEqual(row.store_id, 'platform', `${table}: platform store row found`);
      assert.ok(allowedKeys.has(`${row.tenant_id}\0${row.store_id}`), `${table}: unexpected scope`);
      const val = idCol ? row[idCol] : null;
      if (row.tenant_id === scopeA.tenant) {
        countA += 1;
        if (val != null) seenA.add(String(val));
      } else {
        countB += 1;
        if (val != null) seenB.add(String(val));
      }
    }
    if (idCol) {
      for (const val of seenA) {
        assert.equal(seenB.has(val), false, `${table}: ${idCol}=${val} appeared in both scopes`);
      }
    }
    if (exactA !== undefined) assert.equal(countA, exactA, `${table}: Tenant A count mismatch`);
    if (exactB !== undefined) assert.equal(countB, exactB, `${table}: Tenant B count mismatch`);
    if (minA !== undefined) assert.ok(countA >= minA, `${table}: Tenant A expected >= ${minA}, got ${countA}`);
    if (minB !== undefined) assert.ok(countB >= minB, `${table}: Tenant B expected >= ${minB}, got ${countB}`);
    return rows;
  };

  await assertCoreTable('files', { exactA: 2, exactB: 2 });
  await assertCoreTable('number_series', { exactA: 2, exactB: 2 });
  const issued = await assertCoreTable('number_issued', { exactA: 2, exactB: 2, idCol: 'id' });
  assert.deepEqual(
    issued
      .filter((r) => r.tenant_id === scopeA.tenant)
      .map((r) => r.formatted)
      .sort(),
    ['TEST-000001', 'TEST-000002'],
  );
  assert.deepEqual(
    issued
      .filter((r) => r.tenant_id === scopeB.tenant)
      .map((r) => r.formatted)
      .sort(),
    ['TEST-000001', 'TEST-000002'],
  );
  const inboundRows = await assertCoreTable('inbound_events', {
    extraWhere: `source = 'payment-manual'`,
    exactA: 2,
    exactB: 2,
    idCol: null,
  });
  assert.deepEqual(
    inboundRows
      .filter((r) => r.tenant_id === scopeA.tenant)
      .map((r) => r.event_id)
      .sort(),
    ['shared-parallel-inbound', 'shared-sequential-inbound'],
  );
  assert.deepEqual(
    inboundRows
      .filter((r) => r.tenant_id === scopeB.tenant)
      .map((r) => r.event_id)
      .sort(),
    ['shared-parallel-inbound', 'shared-sequential-inbound'],
  );
  // Any plugin:orders inbound events from outbox relay must also never cross scopes.
  await assertCoreTable('inbound_events', { extraWhere: `source <> 'payment-manual'`, idCol: 'event_id' });
  await assertCoreTable('idempotency_keys', {
    extraWhere: `route LIKE '% /plugins/%'`,
    exactA: 6, // 2 checkouts + 2 captures + 2 refunds
    exactB: 4, // 2 checkouts + 2 refunds
    idCol: 'result_json',
  });
  const nonPluginIdem = await ownerStore.all(
    `SELECT route, tenant_id, store_id FROM idempotency_keys WHERE route NOT LIKE '% /plugins/%'`,
    [],
  );
  assert.ok(
    nonPluginIdem.every((r) => String(r.route).startsWith('POST /api/keys/')),
    `unexpected non-plugin idempotency rows: ${JSON.stringify(nonPluginIdem)}`,
  );
  await assertCoreTable('event_outbox', { minA: 4, minB: 4 });
  await assertCoreTable('processed_events', { minA: 4, minB: 4, idCol: 'event_id' });

  const pubKeys = await ownerStore.all(`SELECT id, for_tenant, for_store FROM publishable_keys`, []);
  assert.equal(pubKeys.filter((k) => k.for_tenant === scopeA.tenant && k.for_store === scopeA.store).length, 1);
  assert.equal(pubKeys.filter((k) => k.for_tenant === scopeB.tenant && k.for_store === scopeB.store).length, 1);
  assert.equal(pubKeys.filter((k) => k.for_tenant === 'platform' || k.for_store === 'platform').length, 0);

  const hosts = await ownerStore.all(`SELECT host, for_tenant, for_store FROM store_hosts`, []);
  assert.equal(hosts.filter((h) => h.for_tenant === scopeA.tenant && h.for_store === scopeA.store).length, 1);
  assert.equal(hosts.filter((h) => h.for_tenant === scopeB.tenant && h.for_store === scopeB.store).length, 1);
  assert.equal(hosts.filter((h) => h.for_tenant === 'platform' || h.for_store === 'platform').length, 0);
});
