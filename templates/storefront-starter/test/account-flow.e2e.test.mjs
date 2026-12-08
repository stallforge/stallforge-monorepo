import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createStorefrontClient } from '@stallforge/storefront-client';
import {
  claimOrders,
  deleteAddress,
  exportFlow,
  forgotFlow,
  getMe,
  getOrder,
  lookupFlow,
  registerFlow,
  requestDeletionFlow,
  resetFlow,
  signInFlow,
  signOutFlow,
  updateAddress,
  updateMe,
  verifyFlow,
} from '../src/lib/account.ts';
import { accountCookie } from '../src/lib/account-session.ts';
import { originAllowed, safeReturnPath } from '../src/lib/redirect.ts';

const KEY = 'pk_example';
const ORIGIN = 'http://127.0.0.1:3100';
const SITE = ORIGIN;
const PASSWORD = 'correct horse battery staple';
const CART_ID = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const CART_TOKEN = 'dG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4=';
const MERGED_ID = '0190a1b2-c3d4-7e5f-8a9b-ffffffffffff';
const MAX_FAILED = 3;

function startStub() {
  const requests = [];
  const state = {
    customers: new Map([
      [
        'asha@example.test',
        {
          id: 'cus_1',
          email: 'asha@example.test',
          password: PASSWORD,
          failed: 0,
          verified: false,
          first_name: 'Asha',
          last_name: 'Rao',
          phone: null,
          marketing_opt_in: false,
        },
      ],
    ]),
    sessions: new Map(),
    addresses: new Map([
      [
        'cus_1',
        [
          {
            id: 'adr_1',
            first_name: 'Asha',
            last_name: 'Rao',
            line1: '12 Example Lane',
            city: 'Pune',
            postal_code: '411001',
            country: 'IN',
          },
        ],
      ],
    ]),
    foreign: new Set(['adr_other']),
    tokens: new Map([
      ['tok_reset_valid_000000', { purpose: 'reset', used: false }],
      ['tok_verify_valid_00000', { purpose: 'verify', used: false }],
    ]),
    mergeFails: false,
    deletionRequests: 0,
    lookupCalls: 0,
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const send = (status, payload, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(payload));
      };
      const refuse = (status, code, reason) =>
        send(status, {
          error: { code, message: 'server text that must never reach a page', details: reason ? { reason } : null },
        });
      if (req.headers['x-publishable-key'] !== KEY || req.headers.origin !== ORIGIN) return refuse(403, 'forbidden');
      const route = new URL(req.url, 'http://stub').pathname.replace(/^\/plugins\/[^/]+/, '');
      const session = /(?:^|;\s*)sf_sid=([^;]+)/.exec(req.headers.cookie ?? '')?.[1] ?? null;
      const me = session ? [...state.customers.values()].find((c) => state.sessions.get(session) === c.id) : undefined;
      const view = (c) => ({
        id: c.id,
        email: c.email,
        first_name: c.first_name,
        last_name: c.last_name,
        phone: c.phone,
        marketing_opt_in: c.marketing_opt_in,
      });
      const key = `${req.method} ${route}`;

      if (key === 'POST /customers/register') return send(202, { ok: true, email_verification_required: false });
      if (key === 'POST /customers/request-password-reset') return send(202, { ok: true });
      if (key === 'POST /customers/sign-in') {
        const customer = state.customers.get(String(body.email).toLowerCase());
        if (customer && customer.failed >= MAX_FAILED) return refuse(401, 'unauthenticated', 'invalid_credentials');
        if (!customer || customer.password !== body.password) {
          if (customer) customer.failed += 1;
          return refuse(401, 'unauthenticated', 'invalid_credentials');
        }
        customer.failed = 0;
        const value = `sfc_${customer.id}abcdefghij.secretsecretsecret`;
        state.sessions.set(value, customer.id);
        const answer = { customer: view(customer), cart_merge: 'none' };
        if (body.guest_cart_id) {
          if (state.mergeFails) answer.cart_merge = 'failed';
          else Object.assign(answer, { cart_merge: 'merged', cart: { id: MERGED_ID, merged_count: 1 } });
        }
        return send(200, answer, { 'set-cookie': `sf_sid=${value}; HttpOnly; SameSite=Lax; Path=/` });
      }
      if (key === 'POST /customers/reset-password' || key === 'POST /customers/verify-email') {
        const purpose = key.includes('reset') ? 'reset' : 'verify';
        if (purpose === 'reset' && String(body.password).length < 12) return refuse(400, 'bad_input');
        const token = state.tokens.get(body.token);
        if (!token || token.purpose !== purpose) return refuse(400, 'bad_input', 'token_invalid');
        if (token.used) return refuse(400, 'bad_input', 'token_used');
        token.used = true;
        return send(200, purpose === 'reset' ? { ok: true } : { verified: true });
      }
      if (key === 'POST /orders/store/lookup' || key === 'POST /store/lookup') {
        state.lookupCalls += 1;
        if (state.lookupCalls > 3) return refuse(429, 'rate_limited');
        if (body.number === 'ORD-1001' && body.email === 'asha@example.test')
          return send(200, {
            id: 'ord_1',
            number: 'ORD-1001',
            state: 'placed',
            payment_state: 'paid',
            currency: 'INR',
            subtotal: '129900',
            shipping_total: '0',
            tax_total: '0',
            total: '129900',
          });
        return refuse(404, 'not_found');
      }

      // Everything below needs the customer session, carried only in the Cookie header.
      if (!me) return refuse(401, 'unauthenticated');
      const addresses = state.addresses.get(me.id) ?? [];
      if (key === 'POST /customers/sign-out') return send(200, { ok: true });
      if (key === 'GET /customers/me') return send(200, { customer: view(me), email_verified: me.verified });
      if (key === 'PATCH /customers/me') {
        Object.assign(me, body);
        return send(200, { customer: view(me) });
      }
      if (key === 'GET /customers/me/orders') return send(200, { items: [], next_cursor: null });
      if (key.startsWith('GET /customers/me/orders/')) return refuse(404, 'not_found');
      if (key === 'POST /customers/me/addresses') {
        const created = { id: `adr_${addresses.length + 1}`, ...body };
        addresses.push(created);
        state.addresses.set(me.id, addresses);
        return send(201, { address: created });
      }
      if (key.startsWith('PATCH /customers/me/addresses/') || key.startsWith('DELETE /customers/me/addresses/')) {
        const id = route.split('/').pop();
        const found = addresses.find((a) => a.id === id);
        if (!found) return refuse(404, 'not_found'); // a foreign id answers the same as a missing one
        if (req.method === 'DELETE')
          state.addresses.set(
            me.id,
            addresses.filter((a) => a.id !== id),
          );
        else Object.assign(found, body);
        return send(200, req.method === 'DELETE' ? { deleted: true } : { address: found });
      }
      if (key === 'POST /customers/me/claim-guest-orders')
        return me.verified
          ? send(200, { claimed_count: 0, order_ids: [] })
          : refuse(403, 'forbidden', 'email_not_verified');
      if (key === 'POST /customers/me/deletion-request') {
        if (body.password !== me.password) return refuse(401, 'unauthenticated', 'invalid_credentials');
        state.deletionRequests += 1;
        return send(202, { status: 'pending' });
      }
      if (key === 'POST /customers/me/export-data')
        return send(200, {
          generated_at: '2026-01-01T00:00:00.000Z',
          customer: view(me),
          addresses,
          orders: [],
          orders_truncated: false,
          groups: [],
          account: {},
        });
      return refuse(404, 'not_found');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, requests, state, port: server.address().port })),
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
  return { stub, deps: { client, cookies, siteUrl: SITE } };
}

async function signedIn(t) {
  const context = await setup(t);
  const result = await signInFlow(context.deps, { email: 'asha@example.test', password: PASSWORD });
  assert.equal(result.kind, 'signed_in');
  return context;
}

test('register answers the same output for a new and an existing email', async (t) => {
  const { deps } = await setup(t);
  const fresh = await registerFlow(deps, { email: 'new@example.test', password: PASSWORD });
  const existing = await registerFlow(deps, { email: 'asha@example.test', password: PASSWORD });
  assert.equal(fresh, 'check_email');
  assert.equal(existing, fresh);
});

test('wrong password, unknown email and a locked account give the same key', async (t) => {
  const { deps } = await setup(t);
  const wrong = await signInFlow(deps, { email: 'asha@example.test', password: 'wrong password here' });
  const unknown = await signInFlow(deps, { email: 'nobody@example.test', password: PASSWORD });
  for (let i = 0; i < MAX_FAILED; i += 1)
    await signInFlow(deps, { email: 'asha@example.test', password: 'wrong password here' });
  const locked = await signInFlow(deps, { email: 'asha@example.test', password: PASSWORD });
  assert.deepEqual(wrong, { kind: 'refused', key: 'sign_in_failed' });
  assert.deepEqual(unknown, wrong);
  assert.deepEqual(locked, wrong);
  assert.equal(accountCookie.read(deps.cookies), null);
});

test('sign-in keeps the session only in the httpOnly cookie and no result contains it', async (t) => {
  const { deps } = await setup(t);
  const result = await signInFlow(deps, { email: 'asha@example.test', password: PASSWORD });
  const stored = deps.cookies.jar.get('account_session');
  assert.equal(stored.options.httpOnly, true);
  assert.equal(stored.options.sameSite, 'lax');
  assert.equal(JSON.stringify(result).includes(stored.value), false);
  assert.equal(JSON.stringify(result).includes('sfc_'), false);
});

test('a guest cart merges, the cookie takes the merged id and keeps the token, and the marker says so', async (t) => {
  const { deps } = await setup(t);
  deps.cookies.set('cart_id', CART_ID, {});
  deps.cookies.set('cart_token', CART_TOKEN, {});
  const result = await signInFlow(deps, { email: 'asha@example.test', password: PASSWORD });
  assert.deepEqual(result, { kind: 'signed_in', merge: 'merged' });
  assert.equal(deps.cookies.get('cart_id').value, MERGED_ID);
  assert.equal(deps.cookies.get('cart_token').value, CART_TOKEN);
});

test('a failed merge still signs in, keeps the guest cart and reports failed', async (t) => {
  const { stub, deps } = await setup(t);
  stub.state.mergeFails = true;
  deps.cookies.set('cart_id', CART_ID, {});
  deps.cookies.set('cart_token', CART_TOKEN, {});
  const result = await signInFlow(deps, { email: 'asha@example.test', password: PASSWORD });
  assert.deepEqual(result, { kind: 'signed_in', merge: 'failed' });
  assert.notEqual(accountCookie.read(deps.cookies), null);
  assert.equal(deps.cookies.get('cart_id').value, CART_ID);
});

test('a hostile next falls back to the account page', () => {
  for (const next of [
    'https://evil.example.test/x',
    '//evil.example.test',
    'javascript:alert(1)',
    '/\\evil.example.test',
  ]) {
    assert.equal(safeReturnPath(next, SITE), '/account');
  }
  assert.equal(safeReturnPath('/cart?merged=1', SITE), '/cart?merged=1');
});

test('a 401 on an account read clears the cookie and returns signed_out', async (t) => {
  const { stub, deps } = await signedIn(t);
  stub.state.sessions.clear(); // the server forgot the session
  const outcome = await getMe(deps);
  assert.deepEqual(outcome, { kind: 'signed_out' });
  assert.equal(accountCookie.read(deps.cookies), null);
});

test('reset and verify spend the token only when called; a second use reads used', async (t) => {
  const { stub, deps } = await setup(t);
  assert.equal(
    [...stub.state.tokens.values()].some((token) => token.used),
    false,
  ); // nothing spent by loading a page
  assert.equal(await resetFlow(deps, 'tok_reset_valid_000000', 'short'), 'password_rule'); // refused before the token is spent
  assert.equal(stub.state.tokens.get('tok_reset_valid_000000').used, false);
  assert.equal(await resetFlow(deps, 'tok_reset_valid_000000', PASSWORD), 'done');
  assert.equal(await resetFlow(deps, 'tok_reset_valid_000000', PASSWORD), 'used');
  assert.equal(await resetFlow(deps, 'tok_unknown_0000000000', PASSWORD), 'expired');
  assert.equal(await verifyFlow(deps, 'tok_verify_valid_00000'), 'done');
  assert.equal(await verifyFlow(deps, 'tok_verify_valid_00000'), 'used');
  assert.equal(await forgotFlow(deps, 'nobody@example.test'), 'sent');
  assert.equal(await forgotFlow(deps, 'asha@example.test'), 'sent');
});

test('a foreign or missing address id reads as not found and shows no data', async (t) => {
  const { deps } = await signedIn(t);
  for (const id of ['adr_other', 'adr_missing']) {
    const outcome = await updateAddress(deps, id, { city: 'Mumbai' });
    assert.equal(outcome.kind, 'answer');
    assert.equal(outcome.result.status, 404);
    assert.equal(JSON.stringify(outcome.result.body ?? null).includes('Pune'), false);
  }
});

test('profile update, address update and address delete carry an idempotency key', async (t) => {
  const { stub, deps } = await signedIn(t);
  await updateMe(deps, { first_name: 'Asha' });
  await updateAddress(deps, 'adr_1', { city: 'Pune' });
  await deleteAddress(deps, 'adr_1');
  const writes = stub.requests.filter((r) => ['PATCH', 'DELETE'].includes(r.method));
  assert.equal(writes.length, 3);
  for (const write of writes) assert.match(write.headers['idempotency-key'] ?? '', /^[0-9a-f-]{36}$/);
});

test('the export passes the bundle through unchanged and a foreign Origin is refused', async (t) => {
  const { deps } = await signedIn(t);
  const result = await exportFlow(deps);
  assert.equal(result.kind, 'bundle');
  const parsed = JSON.parse(result.body);
  assert.equal(parsed.customer.email, 'asha@example.test');
  assert.equal(parsed.orders_truncated, false);
  assert.equal(originAllowed('https://evil.example.test', SITE), false);
  assert.equal(originAllowed('http://127.0.0.1:3100/path', SITE), false);
  assert.equal(originAllowed(SITE, SITE), true);
  assert.equal(originAllowed(null, SITE), true);
});

test('deletion with a wrong password returns the generic failure, records nothing and keeps the session', async (t) => {
  const { stub, deps } = await signedIn(t);
  const wrong = await requestDeletionFlow(deps, 'not the password at all');
  assert.deepEqual(wrong, { kind: 'failed' });
  assert.equal(stub.state.deletionRequests, 0);
  assert.notEqual(accountCookie.read(deps.cookies), null);
  assert.deepEqual(await requestDeletionFlow(deps, PASSWORD), { kind: 'received' });
  assert.equal(stub.state.deletionRequests, 1);
});

test('claiming guest orders is refused for an unverified email with one plain answer', async (t) => {
  const { deps } = await signedIn(t);
  const outcome = await claimOrders(deps);
  assert.equal(outcome.kind, 'answer');
  assert.equal(outcome.result.ok, false);
});

test('lookup answers the same for a missing order and a wrong email, and reports the rate limit', async (t) => {
  const { deps } = await setup(t);
  const missing = await lookupFlow(deps, { number: 'ORD-9999', email: 'asha@example.test' });
  const wrongEmail = await lookupFlow(deps, { number: 'ORD-1001', email: 'other@example.test' });
  assert.deepEqual(missing, { kind: 'not_found' });
  assert.deepEqual(wrongEmail, missing);
  assert.equal((await lookupFlow(deps, { number: 'ORD-1001', email: 'asha@example.test' })).kind, 'found');
  assert.deepEqual(await lookupFlow(deps, { number: 'ORD-1001', email: 'asha@example.test' }), {
    kind: 'rate_limited',
  });
});

test('sign-out clears the cookie even when the server is unreachable', async (t) => {
  const { stub, deps } = await signedIn(t);
  stub.server.closeAllConnections();
  await new Promise((resolve) => stub.server.close(resolve));
  await signOutFlow(deps);
  assert.equal(accountCookie.read(deps.cookies), null);
});

test('every request carried the publishable key and Origin, and customer routes carried the session through Cookie only', async (t) => {
  const { stub, deps } = await signedIn(t);
  await getMe(deps);
  await getOrder(deps, 'ord_1');
  for (const request of stub.requests) {
    assert.equal(request.headers['x-publishable-key'], KEY);
    assert.equal(request.headers.origin, ORIGIN);
    assert.equal(request.headers.authorization, undefined);
  }
  const customerCalls = stub.requests.filter((r) => r.url.includes('/customers/me'));
  assert.ok(customerCalls.length >= 2);
  for (const call of customerCalls) {
    assert.match(call.headers.cookie, /^sf_sid=sfc_[A-Za-z0-9_.-]+$/);
    assert.equal(JSON.stringify(call.body ?? {}).includes('sfc_'), false);
    assert.equal(call.url.includes('sfc_'), false);
  }
});
