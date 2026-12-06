// A fake host with the real commerce plugins loaded and one priced, shippable cart (1200 plus 500 shipping).
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const here = path.dirname(fileURLToPath(import.meta.url));
const ordersDir = path.resolve(here, '../..');
const pluginsRoot = path.resolve(here, '../../..');
const deps = [
  'catalog',
  'pricing',
  'inventory',
  'shipping-manual',
  'tax-manual',
  'payment-manual',
  'customers',
  'cart',
];

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;
export type RouteHost = {
  host: Host;
  cartId: string;
  call(
    plugin: string,
    method: string,
    route: string,
    body: unknown,
    headers?: Record<string, string>,
  ): ReturnType<Host['callRoute']>;
};

export async function withRouteHost(run: (world: RouteHost) => Promise<void>): Promise<void> {
  const host = await createTestkitAdapter().create({
    numberSeries: [
      { name: 'order', prefix: 'ORD-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
      { name: 'order_test', prefix: 'TEST-', include_year: false, pad_width: 6, start: 1, scope_level: 'store' },
    ],
  });
  try {
    for (const name of [...deps, 'orders']) {
      const loaded = await host.load(name === 'orders' ? ordersDir : path.join(pluginsRoot, name));
      assert.equal(loaded.state, 'active', `${name}: ${loaded.errors.join('; ')}`);
    }
    const call: RouteHost['call'] = (plugin, method, route, body, headers = {}) =>
      host.callRoute(plugin, { method, path: route, params: {}, query: {}, headers, body });
    const zone = await call('shipping-manual', 'PUT', '/zones', { name: 'US', countries: ['US'] });
    const option = await call('shipping-manual', 'PUT', '/options', {
      zone_id: (zone.body as { id: string }).id,
      type: 'flat',
      label: 'US Flat',
      amount: '500',
      currency: 'USD',
      estimated_days: 3,
    });
    const product = await call('catalog', 'POST', '/products', {
      title: 'Attempt route',
      handle: 'attempt-route',
      price_min_minor: '1200',
      available: true,
      status: 'published',
      variants: [{ sku: 'ATT-ROUTE', weight_grams: 250, tax_class: 'standard' }],
    });
    const variantId = (product.body as { variants: Array<{ id: string }> }).variants[0]?.id;
    await call('pricing', 'PUT', '/prices', { variant_id: variantId, currency: 'USD', amount: '1200' });
    await call('inventory', 'PUT', '/levels', {
      variant_id: variantId,
      location_id: 'main',
      available: 5,
      manage_inventory: true,
      allow_backorder: false,
    });
    const cart = await call('cart', 'POST', '/carts', { currency: 'USD', country: 'US' });
    const cartId = (cart.body as { id: string }).id;
    await host.callRoute('cart', {
      method: 'POST',
      path: `/carts/${cartId}/lines`,
      params: { id: cartId },
      query: {},
      headers: {},
      body: { variant_id: variantId, quantity: 1 },
    });
    for (const [route, body] of [
      [
        'addresses',
        {
          shipping_address: {
            first_name: 'Test',
            last_name: 'Buyer',
            line1: '1 Market St',
            city: 'Austin',
            region: 'US-TX',
            postal_code: '78701',
            country: 'US',
          },
        },
      ],
      ['shipping', { option_id: (option.body as { id: string }).id }],
    ] as const) {
      const answer = await host.callRoute('cart', {
        method: 'PUT',
        path: `/carts/${cartId}/${route}`,
        params: { id: cartId },
        query: {},
        headers: {},
        body,
      });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    }
    await run({ host, cartId, call });
  } finally {
    await host.close();
  }
}
