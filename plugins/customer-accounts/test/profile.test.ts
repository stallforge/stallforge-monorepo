import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { dependencyStubs } from './stubs.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const customersDir = path.resolve(here, '../../customers');
const password = 'correct-horse-battery';

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => Array<{ plugin: string; action: string; outcome: string; details: unknown }>;
};

const customerRoutes = [
  { method: 'POST', path: '/customers/sign-out' },
  { method: 'GET', path: '/customers/me' },
  { method: 'PATCH', path: '/customers/me' },
  { method: 'GET', path: '/customers/me/addresses' },
  { method: 'POST', path: '/customers/me/addresses' },
  { method: 'PATCH', path: '/customers/me/addresses/addr_1', params: { id: 'addr_1' } },
  { method: 'DELETE', path: '/customers/me/addresses/addr_1', params: { id: 'addr_1' } },
  { method: 'GET', path: '/customers/me/orders' },
  { method: 'GET', path: '/customers/me/orders/ord_1', params: { id: 'ord_1' } },
  { method: 'POST', path: '/customers/me/claim-guest-orders' },
  { method: 'POST', path: '/customers/request-email-verification' },
] as const;

async function withAccounts(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create()) as Host;
  const stubs = dependencyStubs();
  try {
    for (const dir of [customersDir, stubs.orders, stubs.cart, stubs.notifications, pluginDir]) {
      const loaded = await host.load(dir);
      assert.equal(loaded.state, 'active', `${dir}: ${loaded.errors.join('; ')}`);
    }
    host.setSetting('customer-accounts', 'storefront_base_url', 'https://shop.example');
    await run(host);
  } finally {
    await host.close();
  }
}

const call = (
  host: Host,
  method: string,
  routePath: string,
  body: unknown = null,
  options: {
    actor?: { type: 'customer'; id: string; session_id?: string };
    headers?: Record<string, string>;
    params?: Record<string, string>;
    query?: Record<string, unknown>;
  } = {},
) =>
  host.callRoute('customer-accounts', {
    method,
    path: routePath,
    params: options.params ?? {},
    query: options.query ?? {},
    headers: options.headers ?? {},
    body,
    ...(options.actor ? { actor: options.actor } : {}),
  });

async function registerAndActor(
  host: Host,
  email: string,
): Promise<{ id: string; actor: { type: 'customer'; id: string; session_id: string } }> {
  await call(host, 'POST', '/customers/register', { email, password, first_name: 'Ada' });
  const signed = await call(host, 'POST', '/customers/sign-in', { email, password });
  assert.equal(signed.status, 200, JSON.stringify(signed.body));
  const id = (signed.body as { customer: { id: string } }).customer.id;
  return { id, actor: { type: 'customer', id, session_id: `sess_${id}` } };
}

const sampleAddress = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '1 Main St',
  city: 'London',
  postal_code: 'SW1A 2AA',
  country: 'GB',
};

test('every customer-policy route returns 401 without an actor', async () => {
  await withAccounts(async (host) => {
    for (const route of customerRoutes) {
      const answer = await call(host, route.method, route.path, route.method === 'GET' ? null : {}, {
        params: 'params' in route ? route.params : {},
      });
      assert.equal(answer.status, 401, `${route.method} ${route.path}`);
    }
  });
});

test('getMe and updateMe use the actor id and refuse unknown keys', async () => {
  await withAccounts(async (host) => {
    const { actor } = await registerAndActor(host, 'me@example.com');
    const me = await call(host, 'GET', '/customers/me', null, { actor });
    assert.equal(me.status, 200);
    const body = me.body as { customer: { email: string }; email_verified: boolean };
    assert.equal(body.customer.email, 'me@example.com');
    assert.equal(body.email_verified, false);
    assert.equal('password_hash' in body.customer, false);

    const bad = await call(host, 'PATCH', '/customers/me', { email: 'x@example.com' }, { actor });
    assert.equal(bad.status, 400);

    const updated = await call(host, 'PATCH', '/customers/me', { first_name: 'Augusta' }, { actor });
    assert.equal(updated.status, 200);
    assert.equal((updated.body as { customer: { first_name: string } }).customer.first_name, 'Augusta');
  });
});

test('addresses pass through the actor id and cross-customer ids are not found', async () => {
  await withAccounts(async (host) => {
    const a = await registerAndActor(host, 'addr-a@example.com');
    const b = await registerAndActor(host, 'addr-b@example.com');

    const created = await call(
      host,
      'POST',
      '/customers/me/addresses',
      { ...sampleAddress, is_default: true },
      {
        actor: a.actor,
      },
    );
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const addressId = (created.body as { address: { id: string } }).address.id;

    const listed = await call(host, 'GET', '/customers/me/addresses', null, { actor: a.actor });
    assert.equal(listed.status, 200);
    assert.equal((listed.body as { items: unknown[] }).items.length, 1);

    const foreign = await call(host, 'PATCH', `/customers/me/addresses/${addressId}`, sampleAddress, {
      actor: b.actor,
      params: { id: addressId },
    });
    assert.equal(foreign.status, 404);

    const deletedForeign = await call(host, 'DELETE', `/customers/me/addresses/${addressId}`, null, {
      actor: b.actor,
      params: { id: addressId },
    });
    assert.equal(deletedForeign.status, 404);

    const deleted = await call(host, 'DELETE', `/customers/me/addresses/${addressId}`, null, {
      actor: a.actor,
      params: { id: addressId },
    });
    assert.equal(deleted.status, 200);
  });
});

test('orders list clamps limit and maps missing orders to 404', async () => {
  await withAccounts(async (host) => {
    const { actor } = await registerAndActor(host, 'orders@example.com');
    await host.callHandler('orders', 'setAnswer', {
      service: 'list_by_customer',
      answer: { items: [{ id: 'ord_1' }], next_cursor: null },
    });
    await host.callHandler('orders', 'setAnswer', {
      service: 'get_order_for_customer',
      answer: { __throw: true, code: 'not_found', message: 'missing' },
    });

    const listed = await call(host, 'GET', '/customers/me/orders', null, {
      actor,
      query: { limit: '999' },
    });
    assert.equal(listed.status, 200);
    const calls = (await host.callHandler('orders', 'listCalls', {})) as {
      items: Array<{ service: string; payload: { limit?: number; customer_id?: string } }>;
    };
    const listCall = calls.items.find((item) => item.service === 'list_by_customer');
    assert.ok(listCall);
    assert.equal(listCall.payload.limit, 50);
    assert.equal(listCall.payload.customer_id, actor.id);

    const missing = await call(host, 'GET', '/customers/me/orders/ord_missing', null, {
      actor,
      params: { id: 'ord_missing' },
    });
    assert.equal(missing.status, 404);
  });
});

test('claimGuestOrders requires a verified email regardless of the sign-in setting', async () => {
  await withAccounts(async (host) => {
    for (const enabled of [false, true]) {
      const email = `claim-${enabled}@example.com`;
      host.setSetting('customer-accounts', 'email_verification_enabled', false);
      const { id, actor } = await registerAndActor(host, email);
      host.setSetting('customer-accounts', 'email_verification_enabled', enabled);
      const refused = await call(host, 'POST', '/customers/me/claim-guest-orders', {}, { actor });
      assert.equal(refused.status, 403);
      assert.equal(
        (refused.body as { error: { details?: { reason?: string } } }).error.details?.reason,
        'email_not_verified',
      );

      await host.callHandler('customers', 'updateCustomerService', {
        customer_id: id,
        patch: { email_verified_at: '2026-12-08T00:00:00.000Z' },
      });
      await host.callHandler('orders', 'setAnswer', {
        service: 'claim_guest_orders',
        answer: { claimed_count: 2, order_ids: ['o1', 'o2'] },
      });
      const claimed = await call(host, 'POST', '/customers/me/claim-guest-orders', {}, { actor });
      assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
      assert.deepEqual(claimed.body, { claimed_count: 2, order_ids: ['o1', 'o2'] });
      assert.ok(host.audit().some((entry) => entry.action === 'customer.guest_orders_claimed'));
    }
  });
});

test('sign-in merges a guest cart and keeps the cookie when merge fails', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'merge@example.com', password });
    const merged = await call(
      host,
      'POST',
      '/customers/sign-in',
      { email: 'merge@example.com', password, guest_cart_id: 'cart_guest', customer_cart_id: 'cart_mine' },
      { headers: { 'x-cart-token': 'guest-token-value' } },
    );
    assert.equal(merged.status, 200);
    assert.equal((merged.body as { cart_merge: string }).cart_merge, 'merged');
    assert.deepEqual((merged.body as { cart: unknown }).cart, { id: 'cart_customer', merged_count: 1 });
    assert.ok(merged.headers?.['set-cookie']);

    const calls = (await host.callHandler('cart', 'listCalls', {})) as {
      items: Array<{ service: string; payload: Record<string, unknown> }>;
    };
    const mergeCall = calls.items.find((item) => item.service === 'merge_cart');
    assert.ok(mergeCall);
    assert.deepEqual(mergeCall.payload, {
      guest_cart_id: 'cart_guest',
      guest_cart_token: 'guest-token-value',
      customer_id: (merged.body as { customer: { id: string } }).customer.id,
      customer_cart_id: 'cart_mine',
    });

    await host.callHandler('cart', 'setAnswer', {
      service: 'merge_cart',
      answer: { __throw: true, code: 'forbidden', message: 'bad token' },
    });
    const failed = await call(
      host,
      'POST',
      '/customers/sign-in',
      { email: 'merge@example.com', password, guest_cart_id: 'cart_guest' },
      { headers: { 'x-cart-token': 'wrong' } },
    );
    assert.equal(failed.status, 200);
    assert.equal((failed.body as { cart_merge: string }).cart_merge, 'failed');
    assert.ok(failed.headers?.['set-cookie']);
    assert.ok(host.audit().some((entry) => entry.action === 'customer.cart_merge_failed'));
  });
});

test('signOut revokes the actor session and returns the host clear_cookie', async () => {
  await withAccounts(async (host) => {
    const { actor } = await registerAndActor(host, 'out@example.com');
    const out = await call(host, 'POST', '/customers/sign-out', {}, { actor });
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { ok: true });
    assert.match(String(out.headers?.['set-cookie'] ?? ''), /Max-Age=0/i);
  });
});
