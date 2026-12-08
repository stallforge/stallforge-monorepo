import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const customersDir = path.resolve(dir, '../customers');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
  emitted: () => Array<{ name: string; payload: unknown; source: string }>;
  runJob: (plugin: string, id: string) => Promise<unknown>;
};

async function withHost(run: (host: Host) => Promise<void>) {
  const host = (await createTestkitAdapter().create()) as unknown as Host;
  try {
    const customers = await host.load(customersDir);
    assert.equal(customers.state, 'active', customers.errors.join('; '));
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const privacy = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
) =>
  host.callRoute('privacy-retention', {
    method,
    path: pathName,
    params,
    query: {},
    headers: {},
    body,
  });

const customersRoute = (host: Host, method: string, pathName: string, body: unknown = null) =>
  host.callRoute('customers', {
    method,
    path: pathName,
    params: {},
    query: {},
    headers: {},
    body,
  });

async function createCustomer(host: Host, email: string) {
  const created = await customersRoute(host, 'POST', '/customers', {
    email,
    first_name: 'Ada',
    last_name: 'Lovelace',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return (created.body as { id: string }).id;
}

test('hold-blocks: legal hold blocks erasure and leaves customer unchanged', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const customerId = await createCustomer(host, 'hold.blocks@example.com');
    const placed = await privacy(host, 'POST', '/privacy/legal-holds', {
      customer_id: customerId,
      case_ref: 'CASE-100',
    });
    assert.equal(placed.status, 201, JSON.stringify(placed.body));

    await host.emitExternal('customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T18:00:00.000Z',
    });

    const listed = await privacy(host, 'GET', '/privacy/erasure-requests');
    const item = (listed.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'blocked');
    assert.equal(item.blocked_reason, 'legal_hold');
    assert.equal(host.emitted().filter((event) => event.name === 'privacy.erasure_requested').length, 0);

    const customer = await host.callRoute('customers', {
      method: 'GET',
      path: `/customers/${customerId}`,
      params: { id: customerId },
      query: {},
      headers: {},
      body: null,
    });
    assert.equal((customer.body as { status: string }).status, 'active');
    assert.equal((customer.body as { email: string }).email, 'hold.blocks@example.com');
  });
});

test('release-then-complete: releasing hold and reconcile completes the request', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const customerId = await createCustomer(host, 'hold.release@example.com');
    const placed = await privacy(host, 'POST', '/privacy/legal-holds', {
      customer_id: customerId,
      case_ref: 'CASE-200',
    });
    const holdId = (placed.body as { id: string }).id;
    await host.emitExternal('customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T18:30:00.000Z',
    });

    const released = await privacy(host, 'POST', `/privacy/legal-holds/${holdId}/release`, null, {
      id: holdId,
    });
    assert.equal(released.status, 200);

    await host.runJob('privacy-retention', 'reconcile-erasure');
    const listed = await privacy(host, 'GET', '/privacy/erasure-requests');
    const item = (listed.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'completed');
  });
});

test('policy-keep-blocks: keep on customers blocks; keep on orders does not', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    await privacy(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'keep' },
      { data_class: 'customers' },
    );
    const customerId = await createCustomer(host, 'keep.blocks@example.com');
    await host.emitExternal('customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T19:00:00.000Z',
    });
    let listed = await privacy(host, 'GET', '/privacy/erasure-requests');
    let item = (listed.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'blocked');
    assert.equal(item.blocked_reason, 'retention_keep_forever');

    await privacy(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'anonymize', retention_days: 30 },
      { data_class: 'customers' },
    );
    await host.runJob('privacy-retention', 'reconcile-erasure');
    listed = await privacy(host, 'GET', `/privacy/erasure-requests/${item.id}`, null, {
      id: String(item.id),
    });
    item = listed.body as Record<string, unknown>;
    assert.equal(item.status, 'completed');

    await privacy(host, 'PUT', '/privacy/retention-policies/orders', { action: 'keep' }, { data_class: 'orders' });
    const customerId2 = await createCustomer(host, 'orders.keep@example.com');
    await host.emitExternal('customer.deletion_requested', {
      customer_id: customerId2,
      requested_at: '2026-12-07T19:30:00.000Z',
    });
    listed = await privacy(host, 'GET', '/privacy/erasure-requests');
    const second = (listed.body as { items: Array<Record<string, unknown>> }).items.find(
      (row) => row.customer_id === customerId2,
    );
    assert.ok(second);
    assert.equal(second.status, 'completed');
  });
});

test('hold replay and double release are idempotent', async () => {
  await withHost(async (host) => {
    const customerId = await createCustomer(host, 'hold.replay@example.com');
    const first = await privacy(host, 'POST', '/privacy/legal-holds', {
      customer_id: customerId,
      case_ref: 'CASE-300',
    });
    assert.equal(first.status, 201);
    const second = await privacy(host, 'POST', '/privacy/legal-holds', {
      customer_id: customerId,
      case_ref: 'CASE-300',
    });
    assert.equal(second.status, 200);
    assert.equal((second.body as { replayed: boolean }).replayed, true);

    const holdId = (first.body as { id: string }).id;
    const release1 = await privacy(host, 'POST', `/privacy/legal-holds/${holdId}/release`, null, {
      id: holdId,
    });
    assert.equal(release1.status, 200);
    const release2 = await privacy(host, 'POST', `/privacy/legal-holds/${holdId}/release`, null, {
      id: holdId,
    });
    assert.equal(release2.status, 200);
    assert.equal((release2.body as { active: boolean }).active, false);
  });
});
