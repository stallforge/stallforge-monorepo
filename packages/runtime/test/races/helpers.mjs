// @ts-nocheck
// Shared pieces of the checkout race tests: a commerce kernel on PostgreSQL with the controllable payment fixture and
// the race probe, a priced cart with a chosen stock level, the browser start and complete calls, the signed provider
// webhook, and reads of plugin tables and the outbox.
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootCommerce, putCartAddresses, seedManualShipping } from '../setup/commerce.mjs';
import { waitFor } from '../support/wait.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.resolve(here, '../fixtures');
export const PAYMENT = 'controllable-payment';
export const ORIGIN = 'https://shop.example';
// Obviously fake. Never a real secret.
export const FAKE_WEBHOOK_SECRET = 'fixture-webhook-secret-not-a-real-secret';

export const raceFixtures = () => [path.join(FIXTURES, PAYMENT), path.join(FIXTURES, 'race-probe')];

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

async function createPublishableKey(commerce) {
  const scope = commerce.scope();
  const created = await commerce.call('POST', '/api/keys/publishable', {
    headers: { 'Idempotency-Key': `pk-${randomBytes(4).toString('hex')}` },
    body: { tenant_id: scope.tenant, store_id: scope.store, allowed_origins: [ORIGIN], allowed_routes: [] },
  });
  assert.equal(created.status, 201, await created.clone().text());
  return (await created.json()).key;
}

/** Boots commerce with both fixtures, the webhook secret, order numbers, manual capture and a publishable key. */
export async function bootRaces(t, options = {}) {
  const commerce = await bootCommerce(t, { extraPlugins: raceFixtures(), ...options });
  const scope = commerce.scope();
  const hostScope = { tenantId: scope.tenant, storeId: scope.store };
  await commerce.h.kernel.loader.host.setSecret(PAYMENT, 'webhook_secret', FAKE_WEBHOOK_SECRET);
  await defineOrderSeries(commerce);
  await commerce.setSetting('orders', 'capture_mode', 'manual', hostScope);
  await commerce.setSetting('orders', 'mode', 'test', hostScope);
  await commerce.setSetting('catalog', 'default_status', 'published', hostScope);
  commerce.publishableKey = await createPublishableKey(commerce);
  return commerce;
}

/** One product with `stock` units, a flat shipping option and a cart holding one unit with addresses. */
export async function seedCheckout(commerce, { stock = 5, amount = '1999' } = {}) {
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Race Widget',
      handle: `race-${randomBytes(4).toString('hex')}`,
      price_min_minor: amount,
      available: true,
      variants: [{ sku: `RACE-${randomBytes(3).toString('hex')}`, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const variantId = (await created.json()).variants[0].id;
  const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount },
  });
  assert.ok(priced.status === 200 || priced.status === 201, await priced.clone().text());
  const level = await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: stock,
      manage_inventory: true,
      allow_backorder: false,
    },
  });
  assert.ok(level.status === 200 || level.status === 201, await level.clone().text());
  // A country belongs to one zone, so the flat option is made once per kernel data and reused.
  commerce.shippingOptionId ??= (
    await seedManualShipping(commerce, { countries: ['US'], amount: '500', currency: 'USD' })
  ).optionId;
  const optionId = commerce.shippingOptionId;
  const cart = await commerce.call('POST', '/plugins/cart/carts', { body: { currency: 'USD', country: 'US' } });
  assert.equal(cart.status, 201, await cart.clone().text());
  const cartId = (await cart.json()).id;
  const line = await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  assert.ok(line.status === 200 || line.status === 201, await line.clone().text());
  const ship = await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, { body: { option_id: optionId } });
  assert.ok(ship.status === 200 || ship.status === 201, await ship.clone().text());
  await putCartAddresses(commerce, cartId);
  return { cartId, variantId };
}

const asJson = async (response) => {
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : JSON.parse(text) };
};

/** A storefront call: publishable key and Origin, no staff session. */
export function browserCall(commerce, method, route, { body, headers = {} } = {}) {
  return commerce.h.call(method, route, {
    body,
    headers: { Origin: ORIGIN, 'X-Publishable-Key': commerce.publishableKey, ...headers },
  });
}

export const startHeaders = (attemptId) => ({ 'Idempotency-Key': attemptId });
export const completeHeaders = (attemptId) => ({ 'Idempotency-Key': `${attemptId}-complete` });
export const startBody = (cartId) => ({ cart_id: cartId, payment: { provider: PAYMENT } });
export const completeBody = (attemptId) => ({ attempt_id: attemptId, payment: { token: 'tok_fixture' } });

// The store checkout routes are rate limited per key; a refused call never reaches the handler, so it is sent again
// after the wait the server asks for.
export async function storePost(commerce, route, options) {
  for (let tries = 0; ; tries += 1) {
    const response = await browserCall(commerce, 'POST', route, options);
    if (response.status !== 429 || tries >= 5) return asJson(response);
    await response.arrayBuffer();
    const seconds = Number(response.headers.get('retry-after') ?? '1');
    await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(seconds, 1), 5) * 1000));
  }
}

export function startCheckout(commerce, { attemptId, cartId }) {
  return storePost(commerce, '/plugins/orders/store/checkout/start', {
    headers: startHeaders(attemptId),
    body: startBody(cartId),
  });
}

export function completeCheckout(commerce, { attemptId }) {
  return storePost(commerce, '/plugins/orders/store/checkout/complete', {
    headers: completeHeaders(attemptId),
    body: completeBody(attemptId),
  });
}

/** Sets fixture knobs through its staff route. */
export async function control(commerce, set) {
  const answer = await commerce.call('POST', `/plugins/${PAYMENT}/control`, { body: { set } });
  assert.equal(answer.status, 200, await answer.clone().text());
}

/** One service call through the race probe; a service error comes back as `{ error: code }`. */
export async function probe(commerce, plugin, service, input) {
  const answer = await commerce.call('POST', '/plugins/race-probe/call', { body: { plugin, service, input } });
  assert.equal(answer.status, 200, await answer.clone().text());
  return answer.json();
}

export const sweepHolds = (commerce, nowIso) => probe(commerce, 'inventory', 'sweep_expired', { now: nowIso });
export const reconcileNow = (commerce, nowIso) => probe(commerce, 'orders', 'reconcile_checkouts', { now: nowIso });
export const takeStock = (commerce, { attemptId, variantId, quantity = 1 }) =>
  probe(commerce, 'inventory', 'reserve', {
    attempt_id: attemptId,
    lines: [{ variant_id: variantId, quantity }],
    kind: 'checkout',
  });

export const inFuture = (ms) => new Date(Date.now() + ms).toISOString();

// The webhook headers the fixture checks: a unix timestamp and an HMAC-SHA256 over `<timestamp>.<raw body>`.
export function sign(body, { secret = FAKE_WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return { 'x-fixture-timestamp': String(timestamp), 'x-fixture-signature': signature };
}

/** Posts a raw body to the public webhook route, signed unless `headers` says otherwise. */
export async function deliverRaw(commerce, body, headers = sign(body)) {
  const response = await fetch(`http://127.0.0.1:${commerce.h.kernel.address.port}/webhooks/${PAYMENT}/events`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
  return { status: response.status, text: await response.text() };
}

export const rows = async (commerce, plugin, table) => (await commerce.readRows(plugin, table)).items;

export async function attemptRow(commerce, attemptId) {
  return (await rows(commerce, 'orders', 'checkout_attempts')).find((row) => row.attempt_id === attemptId);
}

export async function knobs(commerce) {
  return Object.fromEntries((await rows(commerce, PAYMENT, 'knobs')).map((row) => [row.name, row.value]));
}

export async function callCount(commerce, handler) {
  return (await rows(commerce, PAYMENT, 'calls')).filter((row) => row.handler === handler).length;
}

export async function session(commerce, sessionId) {
  return (await rows(commerce, PAYMENT, 'sessions')).find((row) => row.session_id === sessionId);
}

/** Outbox rows of one event name in the current store. */
export async function outboxNamed(commerce, name) {
  const scope = commerce.scope();
  return commerce.h.kernel.store.transaction(
    (tx) =>
      tx.all('SELECT name, payload_json FROM event_outbox WHERE tenant_id = ? AND store_id = ? AND name = ?', [
        scope.tenant,
        scope.store,
        name,
      ]),
    { scope: { tenant_id: scope.tenant, store_id: scope.store } },
  );
}

export async function waitForKnob(read, name, value, description) {
  await waitFor(async () => (await read())[name] === value, { timeout: 20_000, interval: 25, description });
}
