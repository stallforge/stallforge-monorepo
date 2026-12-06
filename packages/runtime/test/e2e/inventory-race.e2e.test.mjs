import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { bootCommerce, putCartAddresses, seedManualShipping, skipPg } from '../setup/commerce.mjs';

const BUNDLE = process.env.PG_PLUGIN_BUNDLE ?? '';

/**
 * @param {Awaited<ReturnType<typeof bootCommerce>>} commerce
 * @param {{ stock?: number, sku?: string }} [opts]
 */
async function seedSellable(commerce, opts = {}) {
  const scope = commerce.scope();
  await commerce.setSetting('catalog', 'default_status', 'published', {
    tenantId: scope.tenant,
    storeId: scope.store,
  });

  const numbers = commerce.h.kernel.services.numbers;
  try {
    for (const def of [
      { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
      { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
    ]) {
      await numbers.transaction(scope, (tx) => numbers.define(tx, scope, def));
    }
  } catch (error) {
    // Already defined for this store in an earlier case of the same boot.
    if (error?.code !== 'conflict') throw error;
  }

  const sku = opts.sku ?? `INV-${randomBytes(3).toString('hex')}`;
  const created = await commerce.call('POST', '/plugins/catalog/products', {
    body: {
      title: 'Race Widget',
      handle: `race-${randomBytes(3).toString('hex')}`,
      price_min_minor: '999',
      available: true,
      variants: [{ sku, weight_grams: 100, tax_class: 'standard' }],
    },
  });
  assert.equal(created.status, 201, await created.clone().text());
  const product = await created.json();
  const variantId = product.variants[0].id;

  await commerce.call('PUT', '/plugins/pricing/prices', {
    body: { variant_id: variantId, currency: 'USD', amount: '999' },
  });
  await commerce.call('PUT', '/plugins/inventory/levels', {
    body: {
      variant_id: variantId,
      location_id: 'main',
      available: opts.stock ?? 5,
      manage_inventory: true,
      allow_backorder: false,
    },
  });

  return { variantId, sku };
}

/**
 * @param {Awaited<ReturnType<typeof bootCommerce>>} commerce
 * @param {{ variantId: string, optionId: string, quantity?: number }} args
 */
async function seedCart(commerce, { variantId, optionId, quantity = 1 }) {
  const cartRes = await commerce.call('POST', '/plugins/cart/carts', {
    body: { currency: 'USD', country: 'US' },
  });
  assert.equal(cartRes.status, 201, await cartRes.clone().text());
  const cartId = (await cartRes.json()).id;
  const lined = await commerce.call('POST', `/plugins/cart/carts/${cartId}/lines`, {
    body: { variant_id: variantId, quantity },
  });
  assert.ok(lined.status === 200 || lined.status === 201, await lined.clone().text());
  await putCartAddresses(commerce, cartId);
  const shipped = await commerce.call('PUT', `/plugins/cart/carts/${cartId}/shipping`, {
    body: { option_id: optionId },
  });
  assert.equal(shipped.status, 200, await shipped.clone().text());
  return cartId;
}

test('inventory race: concurrent holds, priority order and expiry on PostgreSQL', {
  skip: skipPg || !BUNDLE,
  timeout: 180_000,
}, async (t) => {
  const commerce = await bootCommerce(t);
  const scope = commerce.scope();

  // One US zone for the whole boot so later cases do not hide the option behind an older zone.
  const { optionId } = await seedManualShipping(commerce, {
    label: `Flat ${randomBytes(2).toString('hex')}`,
    amount: '100',
    currency: 'USD',
    estimated_days: 2,
    countries: ['US'],
  });

  // --- twenty concurrent checkouts for five units ---
  {
    const { variantId } = await seedSellable(commerce, { stock: 5 });
    const carts = await Promise.all(
      Array.from({ length: 20 }, () => seedCart(commerce, { variantId, optionId, quantity: 1 })),
    );
    const answers = await Promise.all(
      carts.map(async (cartId, index) => {
        const response = await commerce.call('POST', '/plugins/orders/checkout', {
          body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
          headers: { 'Idempotency-Key': `race-${index}-${randomBytes(2).toString('hex')}` },
        });
        return { status: response.status, body: await response.json() };
      }),
    );
    const placed = answers.filter((answer) => answer.status === 201);
    const refused = answers.filter((answer) => answer.status !== 201);
    assert.equal(placed.length, 5, JSON.stringify(refused.slice(0, 3)));
    assert.equal(refused.length, 15);
    for (const answer of refused) {
      assert.equal(answer.status, 409);
      assert.equal(answer.body.error?.code, 'conflict');
    }
    const levels = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
    assert.equal(levels.items.length, 1);
    assert.equal(levels.items[0].available, 0);
    assert.ok(levels.items.every((row) => row.available >= 0));
    const ledger = await commerce.readRows('inventory', 'movements', { variant_id: variantId });
    const sum = ledger.items.reduce((total, row) => total + Number(row.delta), 0);
    assert.equal(sum, 0);
    assert.equal(ledger.items.filter((row) => row.reason === 'reserve').length, 5);
  }

  // --- twenty concurrent checkouts while a background system-store transaction holds a slot ---
  {
    const { variantId } = await seedSellable(commerce, { stock: 2 });
    const carts = await Promise.all(
      Array.from({ length: 20 }, () => seedCart(commerce, { variantId, optionId, quantity: 1 })),
    );
    const entered = Promise.withResolvers();
    const releaseHeld = Promise.withResolvers();
    const heldTx = commerce.h.kernel.store.transaction(async (tx) => {
      await tx.get('SELECT 1 AS ok');
      entered.resolve();
      await releaseHeld.promise;
    });
    await entered.promise;
    let answers;
    try {
      answers = await Promise.all(
        carts.map(async (cartId, index) => {
          const response = await commerce.call('POST', '/plugins/orders/checkout', {
            body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
            headers: { 'Idempotency-Key': `txcap-${index}-${randomBytes(2).toString('hex')}` },
          });
          return { status: response.status, body: await response.json() };
        }),
      );
    } finally {
      releaseHeld.resolve();
      await heldTx;
    }
    const placed = answers.filter((answer) => answer.status === 201);
    const refused = answers.filter((answer) => answer.status !== 201);
    assert.equal(placed.length, 2, JSON.stringify(refused.slice(0, 3)));
    assert.equal(refused.length, 18);
    for (const answer of refused) {
      assert.equal(answer.status, 409);
      assert.equal(answer.body.error?.code, 'conflict');
    }
    const levels = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
    assert.equal(levels.items.length, 1);
    assert.equal(levels.items[0].available, 0);
    assert.ok(levels.items.every((row) => row.available >= 0));
    const ledger = await commerce.readRows('inventory', 'movements', { variant_id: variantId });
    const sum = ledger.items.reduce((total, row) => total + Number(row.delta), 0);
    assert.equal(sum, 0);
    assert.equal(ledger.items.filter((row) => row.reason === 'reserve').length, 2);
  }

  // --- priority order and no split under concurrency ---
  {
    const { variantId } = await seedSellable(commerce, { stock: 0 });
    await commerce.call('PUT', '/plugins/inventory/locations', {
      body: { name: 'overflow', priority: 1, active: true },
    });
    await commerce.call('PUT', '/plugins/inventory/levels', {
      body: { variant_id: variantId, location_id: 'main', available: 2 },
    });
    await commerce.call('PUT', '/plugins/inventory/levels', {
      body: { variant_id: variantId, location_id: 'overflow', available: 3 },
    });
    const carts = await Promise.all(
      Array.from({ length: 6 }, () => seedCart(commerce, { variantId, optionId, quantity: 2 })),
    );
    const answers = await Promise.all(
      carts.map(async (cartId, index) => {
        const response = await commerce.call('POST', '/plugins/orders/checkout', {
          body: { cart_id: cartId, payment: { provider: 'payment-manual', token: 'test' } },
          headers: { 'Idempotency-Key': `split-${index}-${randomBytes(2).toString('hex')}` },
        });
        return { status: response.status, body: await response.json() };
      }),
    );
    assert.equal(answers.filter((answer) => answer.status === 201).length, 2);
    const levels = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
    assert.ok(levels.items.every((row) => row.available >= 0));
    assert.deepEqual(
      levels.items.map((row) => row.available).sort((a, b) => a - b),
      [0, 1],
    );
  }

  // --- expired hold returns stock when the sweep runs ---
  {
    const { variantId } = await seedSellable(commerce, { stock: 1 });
    await commerce.setSetting('inventory', 'hold_checkout_seconds', 1, {
      tenantId: scope.tenant,
      storeId: scope.store,
    });
    await commerce.callService('inventory', 'reserve', {
      attempt_id: `expire-${randomBytes(3).toString('hex')}`,
      lines: [{ variant_id: variantId, quantity: 1 }],
      kind: 'checkout',
    });
    const held = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
    assert.equal(held.items[0].available, 0);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await commerce.runJob('inventory', 'sweep_expired', { now: new Date().toISOString() });
    const restored = await commerce.readRows('inventory', 'levels', { variant_id: variantId });
    assert.equal(restored.items[0].available, 1);
  }
});
