import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createStorefrontClient } from '#storefront-client';
import { finishFlow, safeRedirectUrl, startFlow } from '../src/lib/checkout.ts';

const KEY = 'pk_example';
const ORIGIN = 'http://127.0.0.1:3100';
const CART = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const TOKEN = 'dG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4=';
const GOOD_ORIGINS = {
  combined: {
    script_src: ['https://js.pay.example'],
    frame_src: ['https://3ds.pay.example'],
    connect_src: [],
    img_src: [],
    style_src: [],
    font_src: [],
  },
};

async function startStub(state) {
  const calls = { start: 0, complete: 0, completeKeys: [] };
  const attempts = new Map();
  const orders = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      const send = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const err = (status, code, details = null) => send(status, { error: { code, message: 'server text', details } });
      if (req.headers['x-publishable-key'] !== KEY || req.headers.origin !== ORIGIN) {
        return err(403, 'forbidden');
      }
      const path = new URL(req.url, 'http://stub').pathname;
      if (path === '/plugins/orders/store/checkout/policy') return send(200, state.policy);
      if (path === '/store/payment-origins') {
        return state.originsFail ? err(503, 'unavailable') : send(200, GOOD_ORIGINS);
      }
      if (path.endsWith('/checkout/start')) {
        calls.start += 1;
        const key = req.headers['idempotency-key'];
        if (state.policy.consent_required) {
          if (!body.consent) return err(400, 'bad_input', { reason: 'consent_required' });
          if (body.consent.terms.policy_version !== state.policy.policy_version) {
            return err(409, 'conflict', {
              reason: 'policy_changed',
              policy_version: state.policy.policy_version,
            });
          }
        }
        if (attempts.has(key) && attempts.get(key).cart_id !== body.cart_id) {
          return err(409, 'conflict');
        }
        if (!attempts.has(key)) attempts.set(key, { cart_id: body.cart_id, consent: body.consent ?? null });
        return send(201, {
          attempt_id: key,
          state: 'session_open',
          client: null,
          amount: '129900',
          currency: 'INR',
        });
      }
      if (path.endsWith('/checkout/complete')) {
        calls.complete += 1;
        calls.completeKeys.push(req.headers['idempotency-key']);
        if (!req.headers['idempotency-key']) return err(400, 'idempotency_key_missing');
        if (state.complete === 'netfail' && calls.complete === 1) return req.socket.destroy();
        if (state.complete === 'decline') return err(402, 'card_declined');
        if (state.complete === 'pending' && calls.complete === 1) {
          return send(202, {
            attempt_id: body.attempt_id,
            state: 'session_open',
            status: 'requires_action',
            code: 'challenge',
            redirect_url: state.redirect ?? 'https://3ds.pay.example/c',
          });
        }
        if (!orders.some((o) => o.attempt === body.attempt_id)) {
          orders.push({
            attempt: body.attempt_id,
            consent: attempts.get(body.attempt_id)?.consent ?? null,
          });
        }
        return send(201, {
          id: 'ord_1',
          number: `ORD-00000${orders.length}`,
          state: 'placed',
          payment_state: 'authorized',
          currency: 'INR',
          subtotal: '129900',
          shipping_total: '9900',
          tax_total: '0',
          total: '139800',
        });
      }
      return err(404, 'not_found');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, calls, orders, attempts, port: server.address().port };
}

function fakeCookies(seed = {}) {
  const jar = new Map(Object.entries(seed).map(([k, v]) => [k, { value: v }]));
  return {
    jar,
    get: (n) => (jar.has(n) && jar.get(n).value !== '' ? { value: jar.get(n).value } : undefined),
    set: (n, v, o) => jar.set(n, { value: v, options: o }),
  };
}

async function setup(t, overrides = {}) {
  const state = {
    policy: {
      consent_required: true,
      policy_version: '2026-01',
      terms_url: 'https://shop.example.test/terms',
      privacy_url: 'https://shop.example.test/privacy',
      marketing_offered: true,
    },
    complete: 'ok',
    originsFail: false,
    ...overrides,
  };
  const stub = await startStub(state);
  t.after(() => stub.server.close());
  const client = createStorefrontClient({
    baseUrl: `http://127.0.0.1:${stub.port}/`,
    publishableKey: KEY,
    origin: ORIGIN,
  });
  const cookies = fakeCookies({ cart_id: CART, cart_token: TOKEN });
  const { loadPaymentOrigins } = await import('../src/lib/payment-origins.ts');
  const deps = {
    client,
    cookies,
    siteUrl: ORIGIN,
    provider: 'manual',
    nodeEnv: 'development',
    origins: () => loadPaymentOrigins(client),
  };
  return { state, stub, cookies, deps };
}

const OFFER = '11111111-2222-4333-8444-555555555555';
const press = (deps, over = {}) =>
  startFlow(deps, { termsChecked: true, marketingChecked: false, offeredKey: OFFER, ...over });

test('a normal placement stores the consent version and clears the cart cookies', async (t) => {
  const { stub, cookies, deps } = await setup(t);
  assert.equal((await press(deps)).kind, 'ready');
  const placed = await finishFlow(deps, { token: 'ok' }, { email: 'owner@example.test' });
  assert.equal(placed.kind, 'placed');
  assert.equal(stub.orders[0].consent.terms.policy_version, '2026-01');
  assert.equal(cookies.get('cart_id'), undefined);
});

test('unchecked terms return terms_required before any start request', async (t) => {
  const { stub, deps } = await setup(t);
  assert.deepEqual(await press(deps, { termsChecked: false }), { kind: 'terms_required' });
  assert.equal(stub.calls.start, 0);
});

test('a policy that changes between page load and Place order returns the new version and no order', async (t) => {
  const { stub, deps } = await setup(t, {
    policy: {
      consent_required: true,
      policy_version: '2026-02',
      terms_url: 'https://shop.example.test/terms',
      privacy_url: 'https://shop.example.test/privacy',
      marketing_offered: false,
    },
  });
  const outcome = await press(deps, { seenVersion: '2026-01' });
  assert.equal(outcome.kind, 'policy_changed');
  assert.equal(outcome.version, '2026-02');
  assert.equal(stub.orders.length, 0);
});

test('marketing is sent only when offered and checked', async (t) => {
  const { stub, deps } = await setup(t);
  await press(deps, { marketingChecked: true });
  assert.equal(stub.attempts.get(OFFER).consent.marketing, true);
});

test('two simultaneous presses of one rendered form produce one order', async (t) => {
  const { stub, deps } = await setup(t);
  const [a, b] = await Promise.all([press(deps), press(deps)]);
  assert.deepEqual([a.kind, b.kind], ['ready', 'ready']);
  await Promise.all([finishFlow(deps, { token: 'ok' }), finishFlow(deps, { token: 'ok' })]);
  assert.equal(stub.orders.length, 1);
});

test('a network failure on complete followed by a retry reuses the key and yields one order', async (t) => {
  const { stub, cookies, deps } = await setup(t, { complete: 'netfail' });
  await press(deps);
  const failed = await finishFlow(deps, { token: 'ok' });
  assert.equal(failed.kind, 'error');
  const keyAfterFailure = cookies.get('checkout_attempt').value;
  const retried = await finishFlow(deps, { token: 'ok' });
  assert.equal(retried.kind, 'placed');
  assert.equal(stub.orders.length, 1);
  assert.ok(keyAfterFailure.includes(OFFER));
});

test('a decline keeps the cart cookies and returns the decline kind', async (t) => {
  const { cookies, deps } = await setup(t, { complete: 'decline' });
  await press(deps);
  assert.equal((await finishFlow(deps, { token: 'fail' })).kind, 'declined');
  assert.ok(cookies.get('cart_id'));
});

test('a 202 leads to pending and a later check places the order exactly once', async (t) => {
  const { stub, deps } = await setup(t, { complete: 'pending' });
  await press(deps);
  assert.equal((await finishFlow(deps, { token: 'pending' })).kind, 'pending');
  // Status check must use a fresh complete key (checkStatus: true) so a stored 202 is not replayed.
  assert.equal((await finishFlow(deps, null, { checkStatus: true })).kind, 'placed');
  assert.equal(stub.orders.length, 1);
  assert.equal(new Set(stub.calls.completeKeys).size, 2);
});

test('a failed origins load refuses without calling start', async (t) => {
  const { stub, deps } = await setup(t, { originsFail: true });
  assert.deepEqual(await press(deps), { kind: 'blocked', reason: 'origins_error' });
  assert.equal(stub.calls.start, 0);
});

test('production with no policy version refuses with policy_not_set', async (t) => {
  const { stub, deps } = await setup(t, {
    policy: {
      consent_required: false,
      policy_version: '',
      terms_url: '',
      privacy_url: '',
      marketing_offered: false,
    },
  });
  assert.deepEqual(await press({ ...deps, nodeEnv: 'production' }), {
    kind: 'blocked',
    reason: 'policy_not_set',
  });
  assert.equal(stub.calls.start, 0);
});

test('development with no policy version places the order and records no consent', async (t) => {
  const { stub, deps } = await setup(t, {
    policy: {
      consent_required: false,
      policy_version: '',
      terms_url: '',
      privacy_url: '',
      marketing_offered: false,
    },
  });
  await press(deps, { termsChecked: false });
  assert.equal((await finishFlow(deps, { token: 'ok' })).kind, 'placed');
  assert.equal(stub.orders[0].consent, null);
});

test('a hostile redirect url is dropped', () => {
  assert.equal(
    safeRedirectUrl('https://evil.example/x', { frame_src: ['https://3ds.pay.example'], script_src: [] }),
    null,
  );
});

test('no result holds the cart token', async (t) => {
  const { deps } = await setup(t);
  const results = [await press(deps), await finishFlow(deps, { token: 'ok' })];
  for (const result of results) assert.equal(JSON.stringify(result).includes(TOKEN), false);
});
