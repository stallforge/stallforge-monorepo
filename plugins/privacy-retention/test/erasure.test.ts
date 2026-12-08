import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const customersDir = path.resolve(dir, '../customers');
const catalogPath = path.resolve(dir, '../../packages/contracts/event-catalog.json');

type AuditEntry = { plugin: string; action: string; outcome?: string; details?: unknown };
type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>> & {
  audit: () => AuditEntry[];
  runJob: (plugin: string, id: string) => Promise<unknown>;
  callHandler: (plugin: string, handler: string, input?: unknown) => Promise<unknown>;
  emitExternal: (name: string, payload?: unknown) => Promise<{ delivered: number }>;
  emitted: () => Array<{ name: string; payload: unknown; source: string }>;
};

async function withHost(run: (host: Host) => Promise<void>, loadCustomers = true) {
  const host = (await createTestkitAdapter().create()) as unknown as Host;
  try {
    if (loadCustomers) {
      const customers = await host.load(customersDir);
      assert.equal(customers.state, 'active', customers.errors.join('; '));
    }
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const privacyRoute = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
  query: Record<string, string> = {},
) =>
  host.callRoute('privacy-retention', {
    method,
    path: pathName,
    params,
    query,
    headers: {},
    body,
  });

const customersRoute = (
  host: Host,
  method: string,
  pathName: string,
  body: unknown = null,
  params: Record<string, string> = {},
) =>
  host.callRoute('customers', {
    method,
    path: pathName,
    params,
    query: {},
    headers: {},
    body,
  });

async function createCustomer(host: Host, email = 'ada.lovelace@example.com') {
  const created = await customersRoute(host, 'POST', '/customers', {
    email,
    first_name: 'Ada',
    last_name: 'Lovelace',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return (created.body as { id: string }).id;
}

function emailHashOf(email: string): string {
  return createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
}

async function emitExternal(host: Host, name: string, payload: unknown): Promise<{ delivered: number }> {
  const fn: unknown = Reflect.get(host, 'emitExternal');
  if (typeof fn !== 'function') throw new Error('testkit host does not expose emitExternal');
  const result: unknown = await fn.call(host, name, payload);
  if (
    result === null ||
    typeof result !== 'object' ||
    !('delivered' in result) ||
    typeof (result as { delivered: unknown }).delivered !== 'number'
  ) {
    throw new Error('unexpected emitExternal result');
  }
  return { delivered: (result as { delivered: number }).delivered };
}

function catalogEvent(name: string) {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
    events: Array<{ name: string; payload_schema: Record<string, unknown> }>;
  };
  const event = catalog.events.find((item) => item.name === name);
  if (!event) {
    throw new Error(`missing catalog event: ${name}`);
  }
  return event;
}

test('catalog events exist with the erasure payload shapes including optional email_hash', () => {
  const deletion = catalogEvent('customer.deletion_requested');
  const requested = catalogEvent('privacy.erasure_requested');
  const completed = catalogEvent('privacy.erasure_completed');
  const housekeeping = catalogEvent('housekeeping.run');

  const deletionProps = (deletion.payload_schema as { properties: Record<string, unknown> }).properties;
  assert.ok(deletionProps.customer_id);
  assert.ok(deletionProps.requested_at);
  assert.ok(deletionProps.email_hash);

  const requestedProps = (requested.payload_schema as { properties: Record<string, unknown> }).properties;
  assert.ok(requestedProps.request_id);
  assert.ok(requestedProps.customer_id);
  assert.ok(requestedProps.email_hash);

  const completedProps = (completed.payload_schema as { properties: Record<string, unknown> }).properties;
  assert.ok(completedProps.request_id);
  assert.ok(completedProps.plugin);

  const houseProps = (housekeeping.payload_schema as { properties: Record<string, unknown> }).properties;
  assert.ok(houseProps.at);
});

test('deletion event completes when expected setting is customers only', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const customerId = await createCustomer(host);
    const delivery = await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T10:00:00.000Z',
    });
    assert.equal(delivery.delivered, 1);

    const listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    assert.equal(listed.status, 200);
    const items = (listed.body as { items: Array<Record<string, unknown>> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'completed');
    assert.deepEqual(items[0].expected, ['customers']);
    assert.deepEqual(items[0].reported, ['customers']);

    const customer = await customersRoute(host, 'GET', `/customers/${customerId}`, null, { id: customerId });
    assert.equal(customer.status, 200);
    assert.equal((customer.body as { status: string }).status, 'anonymized');

    const actions = host
      .audit()
      .filter((entry) => entry.plugin === 'privacy-retention')
      .map((entry) => entry.action)
      .filter((action) =>
        [
          'privacy.erasure_received',
          'privacy.erasure_dispatched',
          'privacy.erasure_plugin_reported',
          'privacy.erasure_completed',
        ].includes(action),
      );
    assert.equal(actions[0], 'privacy.erasure_received');
    assert.equal(actions.at(-1), 'privacy.erasure_completed');
    assert.ok(actions.includes('privacy.erasure_dispatched'));
    assert.ok(actions.includes('privacy.erasure_plugin_reported'));
    // Sync delivery records the subscriber report during emit, before the dispatched ledger row.

    const emitted = host.emitted().filter((event) => event.name === 'privacy.erasure_requested');
    assert.equal(emitted.length, 1);
    assert.deepEqual(emitted[0].payload, {
      request_id: items[0].id,
      customer_id: customerId,
    });
  });
});

test('repeat deletion payload leaves one request still completed', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const customerId = await createCustomer(host);
    const payload = { customer_id: customerId, requested_at: '2026-12-07T10:00:00.000Z' };
    await emitExternal(host, 'customer.deletion_requested', payload);
    await emitExternal(host, 'customer.deletion_requested', payload);

    const listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    const items = (listed.body as { items: Array<Record<string, unknown>> }).items;
    assert.equal(items.length, 1);
    assert.equal(items[0].status, 'completed');

    const received = host
      .audit()
      .filter((entry) => entry.action === 'privacy.erasure_received' && entry.plugin === 'privacy-retention');
    assert.equal(received.length, 1);
  });
});

test('default expected setting leaves request pending with missing plugins', async () => {
  await withHost(async (host) => {
    const customerId = await createCustomer(host);
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T11:00:00.000Z',
    });
    const listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    const item = (listed.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'pending');
    assert.deepEqual(item.reported, ['customers']);
    assert.deepEqual(item.missing, [
      'customer-accounts',
      'fulfillment-records',
      'invoicing',
      'notification-templates',
      'orders',
      'returns',
    ]);
  });
});

test('seven-plugin default stays pending until returns reports', async () => {
  await withHost(async (host) => {
    host.setSetting(
      'privacy-retention',
      'expected_erasure_plugins',
      'customers,orders,customer-accounts,notification-templates,fulfillment-records,invoicing,returns',
    );
    const customerId = await createCustomer(host, 'seven.plugins@example.com');
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-08T09:00:00.000Z',
    });
    let got = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    let item = (got.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'pending');
    for (const plugin of [
      'orders',
      'customer-accounts',
      'notification-templates',
      'fulfillment-records',
      'invoicing',
    ]) {
      await emitExternal(host, 'privacy.erasure_completed', { request_id: item.id, plugin });
    }
    got = await privacyRoute(host, 'GET', `/privacy/erasure-requests/${item.id}`, null, {
      id: String(item.id),
    });
    item = got.body as Record<string, unknown>;
    assert.equal(item.status, 'pending');
    assert.deepEqual(item.missing, ['returns']);

    await emitExternal(host, 'privacy.erasure_completed', { request_id: item.id, plugin: 'returns' });
    got = await privacyRoute(host, 'GET', `/privacy/erasure-requests/${item.id}`, null, {
      id: String(item.id),
    });
    item = got.body as Record<string, unknown>;
    assert.equal(item.status, 'completed');
    assert.deepEqual(item.missing, []);
  });
});

test('reconcile pages through more than one hundred blocked requests', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    await privacyRoute(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'keep' },
      { data_class: 'customers' },
    );
    for (let i = 0; i < 150; i += 1) {
      const customerId = await createCustomer(host, `blocked.page.${i}@example.com`);
      await emitExternal(host, 'customer.deletion_requested', {
        customer_id: customerId,
        requested_at: `2026-12-08T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
      });
    }
    const newestId = await createCustomer(host, 'blocked.page.newest@example.com');
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: newestId,
      requested_at: '2026-12-08T12:00:00.000Z',
    });
    let listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests', null, {}, { status: 'blocked' });
    let blocked = (listed.body as { items: Array<Record<string, unknown>> }).items;
    // Walk every page so we know 151 are blocked before reconcile.
    let blockedCount = blocked.length;
    let cursor = (listed.body as { next_cursor: string | null }).next_cursor;
    while (cursor) {
      listed = await privacyRoute(
        host,
        'GET',
        '/privacy/erasure-requests',
        null,
        {},
        {
          status: 'blocked',
          cursor,
        },
      );
      blocked = (listed.body as { items: Array<Record<string, unknown>> }).items;
      blockedCount += blocked.length;
      cursor = (listed.body as { next_cursor: string | null }).next_cursor;
    }
    assert.equal(blockedCount, 151);

    await privacyRoute(
      host,
      'PUT',
      '/privacy/retention-policies/customers',
      { action: 'anonymize', retention_days: 30 },
      { data_class: 'customers' },
    );
    const job = (await host.runJob('privacy-retention', 'reconcile-erasure')) as {
      dispatched: number;
      evaluated: number;
    };
    assert.ok(job.dispatched >= 151, JSON.stringify(job));

    listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests', null, {}, { status: 'blocked' });
    assert.equal((listed.body as { items: unknown[] }).items.length, 0);
    listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests', null, {}, { status: 'completed' });
    let completed = 0;
    cursor = (listed.body as { next_cursor: string | null }).next_cursor;
    completed += (listed.body as { items: unknown[] }).items.length;
    while (cursor) {
      listed = await privacyRoute(
        host,
        'GET',
        '/privacy/erasure-requests',
        null,
        {},
        {
          status: 'completed',
          cursor,
        },
      );
      completed += (listed.body as { items: unknown[] }).items.length;
      cursor = (listed.body as { next_cursor: string | null }).next_cursor;
    }
    assert.equal(completed, 151);
  });
});

test('customers then orders report completes a two-plugin expectation', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers,orders');
    const customerId = await createCustomer(host);
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T12:00:00.000Z',
    });
    let got = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    let item = (got.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'pending');
    assert.deepEqual(item.missing, ['orders']);

    await emitExternal(host, 'privacy.erasure_completed', {
      request_id: item.id,
      plugin: 'orders',
    });
    got = await privacyRoute(host, 'GET', `/privacy/erasure-requests/${item.id}`, null, {
      id: String(item.id),
    });
    assert.equal(got.status, 200, JSON.stringify(got.body));
    item = got.body as Record<string, unknown>;
    assert.equal(item.status, 'completed');
    assert.deepEqual(item.expected, ['customers', 'orders']);
  });
});

test('empty setting and invalid setting leave request pending with warnings', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', '');
    const customerId = await createCustomer(host, 'empty.setting@example.com');
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T13:00:00.000Z',
    });
    let got = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    const item = (got.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'pending');
    assert.deepEqual(item.warnings, ['expected_erasure_plugins_empty']);

    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'Customers!,bad name');
    const customerId2 = await createCustomer(host, 'invalid.setting@example.com');
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId2,
      requested_at: '2026-12-07T13:30:00.000Z',
    });
    got = await privacyRoute(host, 'GET', '/privacy/erasure-requests', null, {}, { status: 'pending' });
    const pending = (got.body as { items: Array<Record<string, unknown>> }).items.find(
      (row) => row.customer_id === customerId2,
    );
    assert.ok(pending);
    assert.equal(pending.status, 'pending');
    assert.deepEqual(pending.warnings, ['expected_erasure_plugins_invalid']);
  });
});

test('unknown request completion is ignored', async () => {
  await withHost(async (host) => {
    const result = await host.callHandler('privacy-retention', 'onErasureCompleted', {
      request_id: 'missing-request',
      plugin: 'customers',
    });
    assert.deepEqual(result, { ignored: true });
  }, false);
});

test('reconcile completes after operator trims expected plugins', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers,orders');
    const customerId = await createCustomer(host);
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T14:00:00.000Z',
    });
    let got = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    let item = (got.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'pending');

    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const job = await host.runJob('privacy-retention', 'reconcile-erasure');
    assert.ok(job);
    got = await privacyRoute(host, 'GET', `/privacy/erasure-requests/${item.id}`, null, {
      id: String(item.id),
    });
    assert.equal(got.status, 200, JSON.stringify(got.body));
    item = got.body as Record<string, unknown>;
    assert.equal(item.status, 'completed');
    assert.deepEqual(item.expected, ['customers']);
  });
});

test('staff erasure route returns 202 then replayed 200', async () => {
  await withHost(async (host) => {
    // Keep the request open so a second staff call can replay the same row.
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers,orders');
    const customerId = await createCustomer(host);
    const first = await privacyRoute(host, 'POST', '/privacy/erasure-requests', { customer_id: customerId });
    assert.equal(first.status, 202, JSON.stringify(first.body));
    assert.equal((first.body as { replayed: boolean }).replayed, false);
    assert.equal((first.body as { status: string }).status, 'pending');

    const second = await privacyRoute(host, 'POST', '/privacy/erasure-requests', { customer_id: customerId });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal((second.body as { replayed: boolean }).replayed, true);

    const listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    assert.equal((listed.body as { items: unknown[] }).items.length, 1);
  });
});

test('email_hash is forwarded then cleared and never appears in status or audit', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const email = 'hash.case@example.com';
    const hash = emailHashOf(email);
    const customerId = await createCustomer(host, email);
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T15:00:00.000Z',
      email_hash: hash,
    });

    const emitted = host.emitted().filter((event) => event.name === 'privacy.erasure_requested');
    assert.equal(emitted.length, 1);
    assert.deepEqual(emitted[0].payload, {
      request_id: (emitted[0].payload as { request_id: string }).request_id,
      customer_id: customerId,
      email_hash: hash,
    });

    const listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    const item = (listed.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'completed');
    assert.equal(item.has_email_hash, false);
    assert.equal(JSON.stringify(item).includes(hash), false);

    const auditText = JSON.stringify(host.audit());
    assert.equal(auditText.includes(hash), false);
  });
});

test('bad email_hash answers bad_input and creates no request', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const customerId = await createCustomer(host);
    await assert.rejects(
      () =>
        host.callHandler('privacy-retention', 'onDeletionRequested', {
          customer_id: customerId,
          requested_at: '2026-12-07T16:00:00.000Z',
          email_hash: 'not-a-hash',
        }),
      (error: unknown) => (error as { code?: string }).code === 'bad_input',
    );
    const delivery = await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T16:00:00.000Z',
      email_hash: 'not-a-hash',
    });
    assert.equal(delivery.delivered, 0);
    const listed = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    assert.equal((listed.body as { items: unknown[] }).items.length, 0);

    const staff = await privacyRoute(host, 'POST', '/privacy/erasure-requests', {
      customer_id: customerId,
      email_hash: 'ABCDEF',
    });
    assert.equal(staff.status, 400);
    assert.equal((staff.body as { error: { code: string } }).error.code, 'bad_input');
  });
});

test('housekeeping.run runs reconcile for the store', async () => {
  await withHost(async (host) => {
    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers,orders');
    const customerId = await createCustomer(host);
    await emitExternal(host, 'customer.deletion_requested', {
      customer_id: customerId,
      requested_at: '2026-12-07T17:00:00.000Z',
    });
    let got = await privacyRoute(host, 'GET', '/privacy/erasure-requests');
    let item = (got.body as { items: Array<Record<string, unknown>> }).items[0];
    assert.equal(item.status, 'pending');

    host.setSetting('privacy-retention', 'expected_erasure_plugins', 'customers');
    const delivery = await emitExternal(host, 'housekeeping.run', { at: '2026-12-07T17:05:00.000Z' });
    assert.ok(delivery.delivered >= 1);

    got = await privacyRoute(host, 'GET', `/privacy/erasure-requests/${item.id}`, null, {
      id: String(item.id),
    });
    assert.equal(got.status, 200, JSON.stringify(got.body));
    item = got.body as Record<string, unknown>;
    assert.equal(item.status, 'completed');
  });
});
