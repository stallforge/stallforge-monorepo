/**
 * Policy note: the testkit has no permission matrix for resource policies.
 * Manifest policies are asserted by reading plugin.json; 403 enforcement belongs
 * to the route-policy CI job (`npm run test:route-policy`).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { dependencyStubs, stubPlugin } from './stubs.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const customersDir = path.resolve(here, '../../customers');
const cartManifest = JSON.parse(fs.readFileSync(path.resolve(here, '../../cart/plugin.json'), 'utf8')) as {
  version: string;
  services?: Array<{ name: string }>;
};

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
};

type CallRow = { service: string; payload: Record<string, unknown> | null };

async function withAccounts(run: (host: Host) => Promise<void>, options: { cartDir?: string } = {}) {
  const host = (await createTestkitAdapter().create()) as Host;
  const stubs = dependencyStubs();
  const cartDir = options.cartDir ?? stubs.cart;
  try {
    for (const dir of [customersDir, stubs.orders, cartDir, stubs.notifications, pluginDir]) {
      const loaded = await host.load(dir);
      assert.equal(loaded.state, 'active', `${dir}: ${loaded.errors.join('; ')}`);
    }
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
  options: { params?: Record<string, string>; query?: Record<string, unknown> } = {},
) =>
  host.callRoute('customer-accounts', {
    method,
    path: routePath,
    params: options.params ?? {},
    query: options.query ?? {},
    headers: {},
    body,
  });

async function createCustomer(host: Host, email: string): Promise<string> {
  const created = (await host.callHandler('customers', 'createCustomerService', { email })) as {
    customer: { id: string };
  };
  return created.customer.id;
}

async function createGroup(host: Host, name: string): Promise<string> {
  const created = await call(host, 'POST', '/groups', { name });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return (created.body as { id: string }).id;
}

async function listCartGroupCalls(host: Host): Promise<CallRow[]> {
  const listed = (await host.callHandler('cart', 'listCalls', {})) as { items: CallRow[] };
  return listed.items.filter((item) => item.service === 'set_customer_groups');
}

function throwingCartStub(): string {
  const services = (cartManifest.services ?? []).map((item) => item.name);
  return stubPlugin({
    name: 'cart',
    version: cartManifest.version,
    services: services.map((name) => ({
      name,
      defaultAnswer:
        name === 'set_customer_groups'
          ? { __throw: true, code: 'unavailable', message: 'down' }
          : name === 'merge_cart'
            ? { cart_id: 'cart_customer', merged_count: 1 }
            : { ok: true },
    })),
  });
}

test('add member records one sorted call with that group', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-a@example.com');
    const g1 = await createGroup(host, 'Alpha');
    const added = await call(
      host,
      'POST',
      `/groups/${g1}/members`,
      { customer_id: customerId },
      { params: { id: g1 } },
    );
    assert.equal(added.status, 200, JSON.stringify(added.body));
    const calls = await listCartGroupCalls(host);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].payload, { customer_id: customerId, group_ids: [g1] });
  });
});

test('add to a second group records the sorted full list', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-b@example.com');
    const g1 = await createGroup(host, 'Beta-A');
    const g2 = await createGroup(host, 'Beta-B');
    await call(host, 'POST', `/groups/${g1}/members`, { customer_id: customerId }, { params: { id: g1 } });
    await call(host, 'POST', `/groups/${g2}/members`, { customer_id: customerId }, { params: { id: g2 } });
    const calls = await listCartGroupCalls(host);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1].payload, {
      customer_id: customerId,
      group_ids: [g1, g2].sort(),
    });
  });
});

test('add twice records two identical calls', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-c@example.com');
    const g1 = await createGroup(host, 'Gamma');
    const first = await call(
      host,
      'POST',
      `/groups/${g1}/members`,
      { customer_id: customerId },
      { params: { id: g1 } },
    );
    const second = await call(
      host,
      'POST',
      `/groups/${g1}/members`,
      { customer_id: customerId },
      { params: { id: g1 } },
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    const calls = await listCartGroupCalls(host);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].payload, calls[1].payload);
    assert.deepEqual(calls[0].payload, { customer_id: customerId, group_ids: [g1] });
  });
});

test('51st new group returns 409 group_limit and records no call', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-limit@example.com');
    const groupIds: string[] = [];
    for (let i = 0; i < 50; i += 1) {
      const id = await createGroup(host, `Limit-${i}`);
      groupIds.push(id);
      const added = await call(host, 'POST', `/groups/${id}/members`, { customer_id: customerId }, { params: { id } });
      assert.equal(added.status, 200, JSON.stringify(added.body));
    }
    const before = (await listCartGroupCalls(host)).length;
    const extra = await createGroup(host, 'Limit-extra');
    const refused = await call(
      host,
      'POST',
      `/groups/${extra}/members`,
      { customer_id: customerId },
      { params: { id: extra } },
    );
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal((refused.body as { error?: { details?: { reason?: string } } }).error?.details?.reason, 'group_limit');
    assert.equal((await listCartGroupCalls(host)).length, before);

    const again = await call(
      host,
      'POST',
      `/groups/${groupIds[0]}/members`,
      { customer_id: customerId },
      { params: { id: groupIds[0] } },
    );
    assert.equal(again.status, 200, JSON.stringify(again.body));
  });
});

test('remove records the list without that group and deletes the membership', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-rm@example.com');
    const g1 = await createGroup(host, 'Delta-A');
    const g2 = await createGroup(host, 'Delta-B');
    await call(host, 'POST', `/groups/${g1}/members`, { customer_id: customerId }, { params: { id: g1 } });
    await call(host, 'POST', `/groups/${g2}/members`, { customer_id: customerId }, { params: { id: g2 } });
    const removed = await call(host, 'DELETE', `/groups/${g1}/members/${customerId}`, null, {
      params: { id: g1, customer_id: customerId },
    });
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const calls = await listCartGroupCalls(host);
    const last = calls[calls.length - 1];
    assert.deepEqual(last.payload, { customer_id: customerId, group_ids: [g2] });
    const members = await call(host, 'GET', `/groups/${g1}/members`, null, { params: { id: g1 } });
    assert.equal(members.status, 200);
    assert.equal((members.body as { items: unknown[] }).items.length, 0);
  });
});

test('delete group with 120 members syncs each member then clears memberships', async () => {
  await withAccounts(async (host) => {
    const keep = await createGroup(host, 'Keep');
    const doomed = await createGroup(host, 'Doomed');
    const customerIds: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      const customerId = await createCustomer(host, `bulk-${i}@example.com`);
      customerIds.push(customerId);
      await call(host, 'POST', `/groups/${keep}/members`, { customer_id: customerId }, { params: { id: keep } });
      await call(host, 'POST', `/groups/${doomed}/members`, { customer_id: customerId }, { params: { id: doomed } });
    }
    const beforeDelete = (await listCartGroupCalls(host)).length;
    const deleted = await call(host, 'DELETE', `/groups/${doomed}`, null, { params: { id: doomed } });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const after = await listCartGroupCalls(host);
    const deleteCalls = after.slice(beforeDelete);
    assert.equal(deleteCalls.length, 120);
    for (const row of deleteCalls) {
      const payload = row.payload as { customer_id: string; group_ids: string[] };
      assert.ok(customerIds.includes(payload.customer_id));
      assert.deepEqual(payload.group_ids, [keep]);
      assert.equal(payload.group_ids.includes(doomed), false);
    }
    const members = await call(host, 'GET', `/groups/${doomed}/members`, null, { params: { id: doomed } });
    assert.equal(members.status, 404);
  });
});

test('a failing cart sync surfaces the code and a retry repairs the list', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-fail@example.com');
    const g1 = await createGroup(host, 'Fail-A');
    await host.callHandler('cart', 'setAnswer', {
      service: 'set_customer_groups',
      answer: { __throw: true, code: 'unavailable', message: 'down' },
    });
    const failed = await call(
      host,
      'POST',
      `/groups/${g1}/members`,
      { customer_id: customerId },
      { params: { id: g1 } },
    );
    assert.equal(failed.status, 503, JSON.stringify(failed.body));
    assert.equal((failed.body as { error?: { code?: string } }).error?.code, 'unavailable');
    await host.callHandler('cart', 'setAnswer', {
      service: 'set_customer_groups',
      answer: { ok: true },
    });
    const repaired = await call(
      host,
      'POST',
      `/groups/${g1}/members`,
      { customer_id: customerId },
      { params: { id: g1 } },
    );
    assert.equal(repaired.status, 200, JSON.stringify(repaired.body));
    const calls = await listCartGroupCalls(host);
    assert.deepEqual(calls[calls.length - 1].payload, { customer_id: customerId, group_ids: [g1] });
  });
});

test('erasure syncs an empty list then emits completion; a throwing cart skips completion', async () => {
  await withAccounts(async (host) => {
    const customerId = await createCustomer(host, 'sync-erase@example.com');
    const g1 = await createGroup(host, 'Erase-A');
    await call(host, 'POST', `/groups/${g1}/members`, { customer_id: customerId }, { params: { id: g1 } });
    await host.emitExternal('privacy.erasure_requested', {
      request_id: 'req_sync_1',
      customer_id: customerId,
    });
    const calls = await listCartGroupCalls(host);
    assert.deepEqual(calls[calls.length - 1].payload, { customer_id: customerId, group_ids: [] });
    const completions = host
      .emitted()
      .filter((event) => event.name === 'privacy.erasure_completed' && event.source === 'customer-accounts');
    assert.ok(completions.some((event) => (event.payload as { request_id?: string }).request_id === 'req_sync_1'));
  });

  await withAccounts(
    async (host) => {
      const customerId = await createCustomer(host, 'sync-erase-fail@example.com');
      const g1 = await createGroup(host, 'Erase-B');
      // membership add will fail because cart throws; seed membership via data through a successful path is needed
      // Use setAnswer after a successful add is impossible with throwing stub — insert via add after temporarily recovering.
      await host.callHandler('cart', 'setAnswer', {
        service: 'set_customer_groups',
        answer: { ok: true },
      });
      await call(host, 'POST', `/groups/${g1}/members`, { customer_id: customerId }, { params: { id: g1 } });
      await host.callHandler('cart', 'setAnswer', {
        service: 'set_customer_groups',
        answer: { __throw: true, code: 'unavailable', message: 'down' },
      });
      const before = host.emitted().filter((event) => event.name === 'privacy.erasure_completed').length;
      await assert.rejects(
        () =>
          host.callHandler('customer-accounts', 'onErasureRequested', {
            request_id: 'req_sync_fail',
            customer_id: customerId,
          }),
        (error: { code?: string }) => error.code === 'unavailable',
      );
      assert.equal(host.emitted().filter((event) => event.name === 'privacy.erasure_completed').length, before);
    },
    { cartDir: throwingCartStub() },
  );
});
