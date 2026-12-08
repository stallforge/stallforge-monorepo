import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createStorefrontClient } from '#storefront-client';
import { loadHome } from '../src/lib/home.ts';

const PRODUCTS = {
  items: [
    {
      id: 'p1',
      title: 'Mug',
      handle: 'mug',
      images: null,
      available: true,
      price: { currency: 'INR', min: '129900', max: '129900' },
    },
    { id: 'p2', title: 'Lamp', handle: 'lamp', images: null, available: false, price: null },
  ],
  next_cursor: null,
};
const COLLECTIONS = { items: [{ id: 'c1', name: 'Kitchen', handle: 'kitchen' }] };

async function serve(handler) {
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push({ url: request.url, headers: request.headers });
    handler(request, response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    seen,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
const json = (response, status, body) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
};
const envOf = (apiUrl) => ({
  apiUrl,
  publishableKey: 'pk_example',
  siteUrl: 'https://shop.example.test',
  name: 'Example',
  tagline: '',
  currency: 'INR',
  paymentProvider: 'manual',
});
const clientOf = (env) =>
  createStorefrontClient({ baseUrl: env.apiUrl, publishableKey: env.publishableKey, origin: env.siteUrl });

test('both bands load through the client and the request carries the key and the site origin', async () => {
  const server = await serve((request, response) => {
    if (request.url.startsWith('/plugins/catalog/store/products')) return json(response, 200, PRODUCTS);
    if (request.url.startsWith('/plugins/catalog/store/collections')) return json(response, 200, COLLECTIONS);
    return json(response, 404, { error: { code: 'not_found', message: 'no' } });
  });
  try {
    const env = envOf(server.url);
    const home = await loadHome(clientOf(env), env);
    assert.equal(home.products.ok, true);
    assert.equal(home.products.items.length, 2);
    assert.equal(home.collections.ok, true);
    for (const call of server.seen) {
      assert.equal(call.headers['x-publishable-key'], 'pk_example');
      assert.equal(call.headers.origin, 'https://shop.example.test');
    }
    assert.match(server.seen.find((call) => call.url.includes('/store/products')).url, /limit=8/);
  } finally {
    await server.close();
  }
});

test('one failing route leaves the other band intact', async () => {
  const server = await serve((request, response) => {
    if (request.url.startsWith('/plugins/catalog/store/collections')) {
      return json(response, 503, { error: { code: 'unavailable', message: 'later' } });
    }
    return json(response, 200, PRODUCTS);
  });
  try {
    const env = envOf(server.url);
    const home = await loadHome(clientOf(env), env);
    assert.equal(home.products.ok, true);
    assert.deepEqual(home.collections, { ok: false });
  } finally {
    await server.close();
  }
});

test('an unreachable server fails both bands and does not throw', async () => {
  const server = await serve((_request, response) => json(response, 200, {}));
  const url = server.url;
  await server.close();
  const env = envOf(url);
  const home = await loadHome(clientOf(env), env);
  assert.deepEqual(home.products, { ok: false });
  assert.deepEqual(home.collections, { ok: false });
});
