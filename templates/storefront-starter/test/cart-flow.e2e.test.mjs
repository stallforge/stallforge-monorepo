import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createStorefrontClient } from '#storefront-client';
import { addLine, applyCode, ensureCart, loadCart, removeLine, setLine } from '../src/lib/cart.ts';

const KEY = 'pk_example';
const ORIGIN = 'http://127.0.0.1:3100';
const TOKEN = 'dG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4=';
const CART_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

function emptyCart(id = CART_ID) {
  return {
    id,
    currency: 'INR',
    shipping_option_id: null,
    lines: [],
    subtotal: '0',
    shipping: '0',
    tax: '0',
    discount_total: '0',
    adjustments: [],
    total: '0',
    billing_address: null,
    shipping_address: null,
    email: null,
  };
}

function startStub() {
  const requests = [];
  const carts = new Map();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw === '' ? null : JSON.parse(raw);
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (status, payload, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(payload));
      };
      if (req.headers['x-publishable-key'] !== KEY || req.headers.origin !== ORIGIN) {
        return send(403, { error: { code: 'forbidden', message: 'refused' } });
      }
      const url = new URL(req.url, 'http://stub');
      const parts = url.pathname.split('/').filter(Boolean);
      if (req.method === 'POST' && url.pathname === '/plugins/cart/store/carts') {
        const id = CART_ID;
        carts.set(id, emptyCart(id));
        carts.get(id).currency = body?.currency ?? 'INR';
        return send(201, carts.get(id), { 'x-cart-token': TOKEN });
      }
      if (url.pathname === `/plugins/promotions/store/carts/${CART_ID}/promotion`) {
        if (req.headers['x-cart-token'] !== TOKEN) {
          return send(403, { error: { code: 'forbidden', message: 'a cart token is required' } });
        }
        if (req.method === 'POST') {
          if (body?.code === 'ENDED') {
            return send(409, {
              error: { code: 'conflict', message: 'server text', details: { reason: 'ended' } },
            });
          }
          return send(200, { code: body?.code ?? '', label: 'Welcome', type: 'percent' });
        }
        if (req.method === 'DELETE') return send(200, { removed: true });
      }
      const cart = carts.get(parts[4]);
      if (cart === undefined) return send(404, { error: { code: 'not_found', message: 'cart not found' } });
      if (req.headers['x-cart-token'] !== TOKEN) {
        return send(403, { error: { code: 'forbidden', message: 'a cart token is required' } });
      }
      if (req.method === 'GET' && parts[5] === undefined) return send(200, cart);
      if (parts[5] === 'lines') {
        const variantId = decodeURIComponent(parts[6] ?? '');
        cart.lines = cart.lines.filter((line) => line.variant_id !== variantId);
        if (req.method === 'PUT') {
          cart.lines.push({
            line_id: `l-${variantId}`,
            variant_id: variantId,
            title: 'Example Mug',
            sku: 'MUG-1',
            quantity: body.quantity,
            unit_price: '1299',
            line_total: String(1299 * body.quantity),
          });
          cart.subtotal = String(1299 * body.quantity);
          cart.total = cart.subtotal;
        }
        return send(200, cart);
      }
      return send(404, { error: { code: 'not_found', message: 'no route' } });
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, carts, port: server.address().port })),
  );
}

function fakeCookies() {
  const jar = new Map();
  return {
    jar,
    get: (name) => (jar.has(name) && jar.get(name).value !== '' ? { value: jar.get(name).value } : undefined),
    set: (name, value, options) => jar.set(name, { value, options }),
  };
}

async function setup(t) {
  const stub = await startStub();
  t.after(() => stub.server.close());
  const client = createStorefrontClient({
    baseUrl: `http://127.0.0.1:${stub.port}/`,
    publishableKey: KEY,
    origin: ORIGIN,
  });
  const cookies = fakeCookies();
  return { stub, cookies, deps: { client, cookies, siteUrl: ORIGIN, currency: 'INR' } };
}

test('the first add creates a cart and stores two httpOnly lax cookies; the second add sends current plus requested', async (t) => {
  const { stub, cookies, deps } = await setup(t);
  assert.equal((await addLine(deps, 'IN', 'variant_1', 2)).ok, true);
  assert.equal(cookies.jar.get('cart_id').options.httpOnly, true);
  assert.equal(cookies.jar.get('cart_token').options.sameSite, 'lax');
  assert.equal((await addLine(deps, 'IN', 'variant_1', 3)).ok, true);
  const puts = stub.requests.filter((request) => request.method === 'PUT');
  assert.deepEqual(
    puts.map((request) => request.body.quantity),
    [2, 5],
  );
});

test('a 404 on read clears the cookies and returns null', async (t) => {
  const { stub, cookies, deps } = await setup(t);
  await ensureCart(deps, 'IN');
  stub.carts.clear();
  assert.equal(await loadCart(deps), null);
  assert.equal(cookies.get('cart_id'), undefined);
});

test('a refused code returns a copy key and not the server text', async (t) => {
  const { deps } = await setup(t);
  await ensureCart(deps, 'IN');
  const refused = await applyCode(deps, 'ENDED');
  assert.deepEqual(refused, { ok: false, reason: 'expired' });
  assert.equal(JSON.stringify(refused).includes('server text'), false);
});

test('no returned object holds the token, and every request carried the key and the origin', async (t) => {
  const { stub, deps } = await setup(t);
  const results = [
    await addLine(deps, 'IN', 'variant_1', 1),
    await setLine(deps, 'variant_1', 4),
    await removeLine(deps, 'variant_1'),
    await applyCode(deps, 'WELCOME10'),
  ];
  for (const result of results) assert.equal(JSON.stringify(result).includes(TOKEN), false);
  for (const request of stub.requests) {
    assert.equal(request.headers['x-publishable-key'], KEY);
    assert.equal(request.headers.origin, ORIGIN);
    if (!request.url.endsWith('/store/carts') || request.method !== 'POST') {
      if (request.url.includes('/store/carts/')) {
        assert.equal(request.headers['x-cart-token'], TOKEN);
      }
    }
  }
});

test('a wrong key is refused by the stub, as the real gate does', async (t) => {
  const { stub } = await setup(t);
  const bare = createStorefrontClient({
    baseUrl: `http://127.0.0.1:${stub.port}/`,
    publishableKey: 'pk_wrong',
    origin: ORIGIN,
  });
  const created = await bare.createCart({ body: { currency: 'INR', country: 'IN' } });
  assert.equal(created.ok, false);
  assert.equal(created.status, 403);
});
