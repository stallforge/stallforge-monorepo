import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { dependencyStubs } from './stubs.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const customersDir = path.resolve(here, '../../customers');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  emitted: () => Array<{ name: string; payload: unknown; source?: string }>;
};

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
  } = {},
) =>
  host.callRoute('customer-accounts', {
    method,
    path: routePath,
    params: {},
    query: {},
    headers: options.headers ?? {},
    body,
    ...(options.actor ? { actor: options.actor } : {}),
  });

const password = 'correct-horse-battery';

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

async function listNotificationCalls(
  host: Host,
): Promise<Array<{ service: string; payload: Record<string, unknown> }>> {
  const listed = (await host.callHandler('notification-templates', 'listCalls', {})) as {
    items: Array<{ service: string; payload: Record<string, unknown> }>;
  };
  return listed.items.filter((item) => item.service === 'queue_notification');
}

function sha256Hex(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

test('requestDeletion with a wrong password returns 401 and emits nothing', async () => {
  await withAccounts(async (host) => {
    const { actor } = await registerAndActor(host, 'wrong-pass@example.com');
    const before = host.emitted().filter((event) => event.name === 'customer.deletion_requested').length;
    const answer = await call(
      host,
      'POST',
      '/customers/me/deletion-request',
      { password: 'not-the-right-password' },
      { actor },
    );
    assert.equal(answer.status, 401);
    assert.equal((answer.body as { error: { code: string } }).error.code, 'unauthenticated');
    assert.equal(
      (answer.body as { error: { details?: { reason?: string } } }).error.details?.reason,
      'invalid_credentials',
    );
    assert.equal(host.emitted().filter((event) => event.name === 'customer.deletion_requested').length, before);
  });
});

test('requestDeletion emits customer.deletion_requested with email_hash once', async () => {
  await withAccounts(async (host) => {
    const email = 'delete-me@example.com';
    const { id, actor } = await registerAndActor(host, email);
    const first = await call(host, 'POST', '/customers/me/deletion-request', { password }, { actor });
    assert.equal(first.status, 202, JSON.stringify(first.body));
    assert.deepEqual(first.body, { status: 'pending' });

    const events = host
      .emitted()
      .filter((event) => event.name === 'customer.deletion_requested' && event.source === 'customer-accounts');
    assert.equal(events.length, 1);
    const payload = events[0]?.payload as {
      customer_id: string;
      requested_at: string;
      email_hash: string;
    };
    assert.equal(payload.customer_id, id);
    assert.equal(payload.email_hash, sha256Hex(email));
    assert.match(payload.requested_at, /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/);

    const second = await call(host, 'POST', '/customers/me/deletion-request', { password }, { actor });
    assert.equal(second.status, 202);
    assert.deepEqual(second.body, { status: 'pending' });
    assert.equal(
      host
        .emitted()
        .filter((event) => event.name === 'customer.deletion_requested' && event.source === 'customer-accounts').length,
      1,
    );
  });
});

test('privacy.erasure_requested deletes credentials and tokens idempotently', async () => {
  await withAccounts(async (host) => {
    const email = 'erase@example.com';
    const otherEmail = 'keep@example.com';
    const erased = await registerAndActor(host, email);
    const kept = await registerAndActor(host, otherEmail);

    await call(host, 'POST', '/customers/request-password-reset', { email });
    const queuedBefore = (await listNotificationCalls(host)).filter(
      (item) => item.payload.event_name === 'customer.password_reset_requested',
    ).length;
    assert.equal(queuedBefore, 1);

    const requestId = 'req_erase_1';
    await host.emitExternal('privacy.erasure_requested', {
      request_id: requestId,
      customer_id: erased.id,
      email_hash: sha256Hex(email),
    });

    const completions = host
      .emitted()
      .filter((event) => event.name === 'privacy.erasure_completed' && event.source === 'customer-accounts');
    assert.ok(
      completions.some((event) => {
        const payload = event.payload as { request_id?: string; plugin?: string };
        return payload.request_id === requestId && payload.plugin === 'customer-accounts';
      }),
    );

    await host.emitExternal('privacy.erasure_requested', {
      request_id: requestId,
      customer_id: erased.id,
    });
    const completionsAgain = host
      .emitted()
      .filter((event) => event.name === 'privacy.erasure_completed' && event.source === 'customer-accounts');
    assert.equal(completionsAgain.length, 2);

    const signInErased = await call(host, 'POST', '/customers/sign-in', { email, password });
    assert.equal(signInErased.status, 401);

    const resetAfter = await call(host, 'POST', '/customers/request-password-reset', { email });
    assert.equal(resetAfter.status, 202);
    const queuedAfter = (await listNotificationCalls(host)).filter(
      (item) => item.payload.event_name === 'customer.password_reset_requested',
    ).length;
    assert.equal(queuedAfter, queuedBefore);

    const signInKept = await call(host, 'POST', '/customers/sign-in', {
      email: otherEmail,
      password,
    });
    assert.equal(signInKept.status, 200, JSON.stringify(signInKept.body));
    assert.equal((signInKept.body as { customer: { id: string } }).customer.id, kept.id);
  });
});

test('onErasureRequested refuses malformed payloads without emitting completion', async () => {
  await withAccounts(async (host) => {
    const before = host.emitted().filter((event) => event.name === 'privacy.erasure_completed').length;

    await assert.rejects(
      () => host.callHandler('customer-accounts', 'onErasureRequested', { customer_id: 'cus_x' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_input',
    );
    await assert.rejects(
      () => host.callHandler('customer-accounts', 'onErasureRequested', { request_id: 'req_x' }),
      (error: unknown) => (error as { code?: string }).code === 'bad_input',
    );

    assert.equal(host.emitted().filter((event) => event.name === 'privacy.erasure_completed').length, before);
  });
});

test('erasure removes only the erased customer memberships', async () => {
  await withAccounts(async (host) => {
    const a = await registerAndActor(host, 'group-a@example.com');
    const b = await registerAndActor(host, 'group-b@example.com');
    const created = await host.callRoute('customer-accounts', {
      method: 'POST',
      path: '/groups',
      params: {},
      query: {},
      headers: {},
      body: { name: 'Shared' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const groupId = (created.body as { id: string }).id;

    for (const customerId of [a.id, b.id]) {
      const added = await host.callRoute('customer-accounts', {
        method: 'POST',
        path: `/groups/${groupId}/members`,
        params: { id: groupId },
        query: {},
        headers: {},
        body: { customer_id: customerId },
      });
      assert.equal(added.status, 200, JSON.stringify(added.body));
    }

    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_group_erase',
      customer_id: a.id,
    });

    const members = await host.callRoute('customer-accounts', {
      method: 'GET',
      path: `/groups/${groupId}/members`,
      params: { id: groupId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal(members.status, 200);
    const items = (members.body as { items: Array<{ customer_id: string }> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.customer_id, b.id);
  });
});

test('erasure source names no other plugin', () => {
  const source = fs.readFileSync(path.join(pluginDir, 'src/privacy.ts'), 'utf8');
  const start = source.indexOf('export async function onErasureRequested');
  assert.ok(start >= 0);
  const erasure = source.slice(start);
  for (const name of ['orders', 'customers', 'notification-templates', 'cart', 'returns', 'invoicing']) {
    assert.equal(
      erasure.includes(`'${name}'`) || erasure.includes(`"${name}"`),
      false,
      `erasure handler mentions ${name}`,
    );
  }
  assert.match(erasure, /ctx\.plugin\.name/);
});

function containsForbiddenKey(value: unknown): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(containsForbiddenKey);
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'password_hash' || key === 'token_hash' || key === 'token') return true;
    if (containsForbiddenKey(nested)) return true;
  }
  return false;
}

const sampleAddress = {
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '1 Main St',
  city: 'London',
  postal_code: 'SW1A 2AA',
  country: 'GB',
};

test('exportMyData returns only the actor bundle without credential fields', async () => {
  await withAccounts(async (host) => {
    const a = await registerAndActor(host, 'export-a@example.com');
    const b = await registerAndActor(host, 'export-b@example.com');

    const addr = await call(host, 'POST', '/customers/me/addresses', sampleAddress, { actor: a.actor });
    assert.equal(addr.status, 201, JSON.stringify(addr.body));
    await call(
      host,
      'POST',
      '/customers/me/addresses',
      { ...sampleAddress, line1: '2 Other St' },
      {
        actor: b.actor,
      },
    );

    const group = await host.callRoute('customer-accounts', {
      method: 'POST',
      path: '/groups',
      params: {},
      query: {},
      headers: {},
      body: { name: 'ExportShared' },
    });
    const groupId = (group.body as { id: string }).id;
    for (const customerId of [a.id, b.id]) {
      await host.callRoute('customer-accounts', {
        method: 'POST',
        path: `/groups/${groupId}/members`,
        params: { id: groupId },
        query: {},
        headers: {},
        body: { customer_id: customerId },
      });
    }

    await host.callHandler('orders', 'setAnswer', {
      service: 'list_by_customer',
      answer: {
        __sequence: [
          {
            items: [{ id: 'ord_a1', customer_marker: a.id }],
            next_cursor: 'page2',
          },
          {
            items: [{ id: 'ord_a2', customer_marker: a.id }],
            next_cursor: null,
          },
        ],
      },
    });

    const exported = await call(host, 'POST', '/customers/me/export-data', {}, { actor: a.actor });
    assert.equal(exported.status, 200, JSON.stringify(exported.body));
    const bundle = exported.body as {
      generated_at: string;
      customer: { id: string; email: string };
      addresses: Array<{ line1?: string }>;
      orders: Array<{ id: string }>;
      orders_truncated: boolean;
      groups: Array<{ id: string; name: string }>;
      account: { email_verified_at: string | null; password_changed_at: string | null };
    };

    assert.equal(bundle.customer.id, a.id);
    assert.equal(bundle.customer.email, 'export-a@example.com');
    assert.equal(bundle.addresses.length, 1);
    assert.equal(bundle.addresses[0]?.line1, '1 Main St');
    assert.equal(bundle.orders.length, 2);
    assert.equal(bundle.orders_truncated, false);
    assert.equal(bundle.groups.length, 1);
    assert.equal(bundle.groups[0]?.name, 'ExportShared');
    assert.equal('password_hash' in bundle.account, false);
    assert.ok(typeof bundle.account.password_changed_at === 'string' || bundle.account.password_changed_at === null);
    assert.equal(containsForbiddenKey(bundle), false);
    assert.equal(JSON.stringify(bundle).includes(b.id), false);
    assert.equal(JSON.stringify(bundle).includes('2 Other St'), false);
    assert.equal(JSON.stringify(bundle).includes('export-b@example.com'), false);
  });
});

test('exportMyData sets orders_truncated after twenty pages', async () => {
  await withAccounts(async (host) => {
    const { actor } = await registerAndActor(host, 'export-trunc@example.com');
    await host.callHandler('orders', 'setAnswer', {
      service: 'list_by_customer',
      answer: { items: [{ id: 'ord_keep' }], next_cursor: 'never-ends' },
    });
    const exported = await call(host, 'POST', '/customers/me/export-data', {}, { actor });
    assert.equal(exported.status, 200, JSON.stringify(exported.body));
    const bundle = exported.body as { orders: unknown[]; orders_truncated: boolean };
    assert.equal(bundle.orders.length, 20 * 1);
    assert.equal(bundle.orders_truncated, true);
  });
});
