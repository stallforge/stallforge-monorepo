// @ts-nocheck
// Shared by the Razorpay end-to-end test and the plugin's owner-run live tool: boot commerce on PostgreSQL with the
// plugin configured, seed an INR cart and drive the store checkout routes.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootRaces, raceFixtures, rows, storePost } from '../races/helpers.mjs';
import { putCartAddresses, seedManualShipping } from '../setup/commerce.mjs';

export const PLUGIN = 'payment-razorpay';
export const PLUGIN_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../plugins', PLUGIN);

const hex = () => randomBytes(4).toString('hex');

/**
 * Boots commerce with the plugin, stores its key id and secrets, then activates it (the plugin is refused at boot
 * until its required settings and secrets exist). Leave `fetchImpl` out to reach the real Razorpay API.
 */
export async function bootRazorpay(t, { keyId, keySecret, apiBasic, webhookSecret, fetchImpl }) {
  const commerce = await bootRaces(t, {
    extraPlugins: [...raceFixtures(), PLUGIN_DIR],
    ...(typeof fetchImpl === 'function' ? { fetchImpl } : {}),
  });
  const scope = commerce.scope();
  await commerce.setSetting(PLUGIN, 'key_id', keyId);
  const host = commerce.h.kernel.loader.host;
  await host.setSecret(PLUGIN, 'key_secret', keySecret);
  await host.setSecret(PLUGIN, 'api_basic', apiBasic);
  await host.setSecret(PLUGIN, 'webhook_secret', webhookSecret);
  const activated = await commerce.h.kernel.loader.activate(PLUGIN, { actor: { type: 'system' } });
  assert.equal(activated.state, 'active', JSON.stringify(activated));
  commerce.hostScope = { tenantId: scope.tenant, storeId: scope.store };
  return commerce;
}

/** One INR product with `stock` units, flat Indian shipping and a cart holding one unit with Indian addresses. */
export async function seedInrCart(commerce, { stock = 5 } = {}) {
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Razorpay Widget',
      handle: `rzp-${hex()}`,
      price_min_minor: '29900',
      available: true,
      variants: [{ sku: `RZP-${hex()}`, weight_grams: 250, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const variantId = (await created.json()).variants[0].id;
  const priced = await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'INR', amount: '29900' },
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
  commerce.inrOptionId ??= (
    await seedManualShipping(commerce, { countries: ['IN'], amount: '500', currency: 'INR', label: 'IN Flat' })
  ).optionId;
  const cart = await commerce.call('POST', '/plugins/cart/carts', { body: { currency: 'INR', country: 'IN' } });
  assert.equal(cart.status, 201, await cart.clone().text());
  const cartId = (await cart.json()).id;
  const line = await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity: 1 },
  });
  assert.ok(line.status === 200 || line.status === 201, await line.clone().text());
  const ship = await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, {
    body: { option_id: commerce.inrOptionId },
  });
  assert.ok(ship.status === 200 || ship.status === 201, await ship.clone().text());
  await putCartAddresses(commerce, cartId, {
    country: 'IN',
    region: 'IN-KA',
    postal_code: '560001',
    city: 'Bengaluru',
  });
  return { cartId, variantId };
}

const post = (commerce, route, idempotencyKey, body) =>
  storePost(commerce, route, { headers: { 'Idempotency-Key': idempotencyKey }, body });

export const startCheckout = (commerce, attemptId, cartId) =>
  post(commerce, '/plugins/orders/store/checkout/start', attemptId, { cart_id: cartId, payment: { provider: PLUGIN } });

export const completeCheckout = (commerce, attemptId, providerPayload) =>
  post(commerce, '/plugins/orders/store/checkout/complete', `${attemptId}-complete`, {
    attempt_id: attemptId,
    payment: { provider_payload: providerPayload },
  });

export const ordersOf = async (commerce, attemptId) =>
  (await rows(commerce, 'orders', 'orders')).filter((row) => row.attempt_id === attemptId);

export const ledgerOf = async (commerce, attemptId) =>
  (await rows(commerce, 'orders', 'payments')).filter((row) => row.attempt_id === attemptId);

/** The public webhook URL of the running kernel. */
export const webhookUrl = (commerce) =>
  `http://127.0.0.1:${commerce.h.kernel.address.port}/webhooks/${PLUGIN}/razorpay`;
