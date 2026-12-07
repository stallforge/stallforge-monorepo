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
import { dependencyStubs } from './stubs.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const customersDir = path.resolve(here, '../../customers');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  audit: () => Array<{ action: string; target?: string; details?: { target?: string } }>;
};

async function withAccounts(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create()) as Host;
  const stubs = dependencyStubs();
  try {
    for (const dir of [customersDir, stubs.orders, stubs.cart, stubs.notifications, pluginDir]) {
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

test('manifest declares customer-groups read and write policies on every group route', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')) as {
    policies?: Array<{ resource: string; operations: string[] }>;
    routes: Array<{ path: string; policy?: string }>;
  };
  const policy = manifest.policies?.find((item) => item.resource === 'customer-groups');
  assert.ok(policy);
  assert.deepEqual(policy.operations.sort(), ['read', 'write']);
  const groupRoutes = manifest.routes.filter((route) => route.path.startsWith('/groups'));
  assert.equal(groupRoutes.length, 8);
  for (const route of groupRoutes) {
    assert.match(String(route.policy), /^customer-groups:(read|write)$/, route.path);
  }
});

test('createGroup returns 201 and rejects a duplicate name with 409', async () => {
  await withAccounts(async (host) => {
    const created = await call(host, 'POST', '/groups', { name: ' VIP ', description: 'members' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const body = created.body as { id: string; name: string; description: string | null };
    assert.equal(body.name, 'VIP');
    assert.equal(body.description, 'members');
    assert.ok(
      host.audit().some((entry) => {
        const details = entry.details as { target?: string } | undefined;
        return entry.action === 'customer_group.created' && details?.target === body.id;
      }),
    );

    const dup = await call(host, 'POST', '/groups', { name: 'VIP' });
    assert.equal(dup.status, 409);
    assert.equal((dup.body as { error: { code: string } }).error.code, 'conflict');
    assert.equal((dup.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'group_name_taken');
  });
});

test('listGroups paginates and getGroup reports a capped member count', async () => {
  await withAccounts(async (host) => {
    for (let i = 0; i < 3; i += 1) {
      const answer = await call(host, 'POST', `/groups`, { name: `G${i}` });
      assert.equal(answer.status, 201);
    }
    const page = await call(host, 'GET', '/groups', null, { query: { limit: 2 } });
    assert.equal(page.status, 200);
    const listed = page.body as { items: unknown[]; next_cursor: string | null };
    assert.equal(listed.items.length, 2);
    assert.ok(listed.next_cursor);

    const created = await call(host, 'POST', '/groups', { name: 'Counted' });
    const groupId = (created.body as { id: string }).id;
    const customerId = await createCustomer(host, 'member@example.com');
    await call(host, 'POST', `/groups/${groupId}/members`, { customer_id: customerId }, { params: { id: groupId } });
    const got = await call(host, 'GET', `/groups/${groupId}`, null, { params: { id: groupId } });
    assert.equal(got.status, 200);
    const view = got.body as { member_count: number; member_count_capped: boolean; name: string };
    assert.equal(view.name, 'Counted');
    assert.equal(view.member_count, 1);
    assert.equal(view.member_count_capped, false);
  });
});

test('updateGroup renames and rejects a taken name', async () => {
  await withAccounts(async (host) => {
    const a = await call(host, 'POST', '/groups', { name: 'Alpha' });
    const b = await call(host, 'POST', '/groups', { name: 'Beta' });
    const aId = (a.body as { id: string }).id;
    await call(host, 'POST', '/groups', { name: 'Gamma' });

    const updated = await call(
      host,
      'PATCH',
      `/groups/${aId}`,
      { name: 'Alpha2', description: 'x' },
      { params: { id: aId } },
    );
    assert.equal(updated.status, 200);
    assert.equal((updated.body as { name: string }).name, 'Alpha2');

    const clash = await call(host, 'PATCH', `/groups/${aId}`, { name: 'Beta' }, { params: { id: aId } });
    assert.equal(clash.status, 409);
    void b;
  });
});

test('deleteGroup removes more than 50 memberships', async () => {
  await withAccounts(async (host) => {
    const created = await call(host, 'POST', '/groups', { name: 'Large' });
    const groupId = (created.body as { id: string }).id;
    const ids: string[] = [];
    for (let i = 0; i < 120; i += 1) {
      ids.push(await createCustomer(host, `bulk${i}@example.com`));
    }
    for (const customerId of ids) {
      const added = await call(
        host,
        'POST',
        `/groups/${groupId}/members`,
        { customer_id: customerId },
        { params: { id: groupId } },
      );
      assert.equal(added.status, 200, JSON.stringify(added.body));
    }

    const deleted = await call(host, 'DELETE', `/groups/${groupId}`, {}, { params: { id: groupId } });
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { deleted: true });

    const missing = await call(host, 'GET', `/groups/${groupId}`, null, { params: { id: groupId } });
    assert.equal(missing.status, 404);

    const again = await call(host, 'DELETE', `/groups/${groupId}`, {}, { params: { id: groupId } });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, { deleted: true });
  });
});

test('add and remove group members are idempotent and validate the customer', async () => {
  await withAccounts(async (host) => {
    const created = await call(host, 'POST', '/groups', { name: 'Members' });
    const groupId = (created.body as { id: string }).id;
    const customerId = await createCustomer(host, 'join@example.com');

    const first = await call(
      host,
      'POST',
      `/groups/${groupId}/members`,
      { customer_id: customerId },
      { params: { id: groupId } },
    );
    const second = await call(
      host,
      'POST',
      `/groups/${groupId}/members`,
      { customer_id: customerId },
      { params: { id: groupId } },
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(first.body, { added: true });
    assert.deepEqual(second.body, { added: true });

    const listed = await call(host, 'GET', `/groups/${groupId}/members`, null, { params: { id: groupId } });
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<{ customer_id: string }> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0]?.customer_id, customerId);

    const unknown = await call(
      host,
      'POST',
      `/groups/${groupId}/members`,
      { customer_id: 'cus_missing' },
      { params: { id: groupId } },
    );
    assert.equal(unknown.status, 404);

    const removed = await call(
      host,
      'DELETE',
      `/groups/${groupId}/members/${customerId}`,
      {},
      { params: { id: groupId, customer_id: customerId } },
    );
    const removedAgain = await call(
      host,
      'DELETE',
      `/groups/${groupId}/members/${customerId}`,
      {},
      { params: { id: groupId, customer_id: customerId } },
    );
    assert.equal(removed.status, 200);
    assert.equal(removedAgain.status, 200);
    assert.deepEqual(removed.body, { removed: true });
    assert.deepEqual(removedAgain.body, { removed: true });

    const empty = await call(host, 'GET', `/groups/${groupId}/members`, null, { params: { id: groupId } });
    assert.equal((empty.body as { items: unknown[] }).items.length, 0);
  });
});
