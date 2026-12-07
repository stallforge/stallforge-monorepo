import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withHost(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
  try {
    const loaded = await host.load(dir);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
    await run(host);
  } finally {
    await host.close();
  }
}

const route = (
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

async function createCustomerWithAddresses(host: Host) {
  const created = await route(host, 'POST', '/customers', {
    email: 'Ada.Lovelace@Example.com',
    first_name: 'Ada',
    last_name: 'Lovelace',
    phone: '+44123456',
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const customerId = (created.body as { id: string }).id;

  for (const line1 of ['10 Downing St', '221B Baker St']) {
    const address = await route(
      host,
      'POST',
      `/customers/${customerId}/addresses`,
      {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1,
        city: 'London',
        postal_code: 'SW1A 2AA',
        country: 'GB',
      },
      { id: customerId },
    );
    assert.equal(address.status, 201, JSON.stringify(address.body));
  }
  return customerId;
}

async function emitExternal(host: Host, name: string, payload: unknown): Promise<{ delivered: number }> {
  const fn: unknown = Reflect.get(host, 'emitExternal');
  if (typeof fn !== 'function') {
    throw new Error('testkit host does not expose emitExternal');
  }
  const result: unknown = await fn.call(host, name, payload);
  if (
    result === null ||
    typeof result !== 'object' ||
    !('delivered' in result) ||
    typeof result.delivered !== 'number'
  ) {
    throw new Error('unexpected emitExternal result');
  }
  return { delivered: result.delivered };
}

test('privacy.erasure_requested anonymizes customer and addresses and emits privacy.erasure_completed', async () => {
  await withHost(async (host) => {
    const customerId = await createCustomerWithAddresses(host);

    const delivery = await emitExternal(host, 'privacy.erasure_requested', {
      request_id: 'r1',
      customer_id: customerId,
      email_hash: 'a'.repeat(64),
    });
    assert.equal(delivery.delivered, 1);

    const got = await route(host, 'GET', `/customers/${customerId}`, null, { id: customerId });
    assert.equal(got.status, 200);
    const row = got.body as Record<string, unknown>;
    assert.equal(row.email, `anonymized-${customerId}@anonymized.invalid`);
    assert.equal(row.first_name, null);
    assert.equal(row.last_name, null);
    assert.equal(row.phone, null);
    assert.equal(row.marketing_opt_in, null);
    assert.equal(row.email_verified_at, null);
    assert.equal(row.status, 'anonymized');
    assert.equal(typeof row.deleted_at, 'string');
    assert.equal(typeof row.anonymized_at, 'string');

    const addresses = await route(host, 'GET', `/customers/${customerId}/addresses`, null, { id: customerId });
    assert.equal(addresses.status, 200);
    assert.equal((addresses.body as { items: unknown[] }).items.length, 0);

    const completions = host.emitted().filter((event) => event.name === 'privacy.erasure_completed');
    assert.equal(completions.length, 1);
    assert.deepEqual(completions[0].payload, { request_id: 'r1', plugin: 'customers' });
  });
});

test('repeat privacy.erasure_requested is idempotent and emits a second completion', async () => {
  await withHost(async (host) => {
    const customerId = await createCustomerWithAddresses(host);

    const first = await emitExternal(host, 'privacy.erasure_requested', {
      request_id: 'r1',
      customer_id: customerId,
    });
    assert.equal(first.delivered, 1);

    const afterFirst = await route(host, 'GET', `/customers/${customerId}`, null, { id: customerId });
    assert.equal(afterFirst.status, 200);
    const firstRow = afterFirst.body as Record<string, unknown>;

    const second = await emitExternal(host, 'privacy.erasure_requested', {
      request_id: 'r2',
      customer_id: customerId,
    });
    assert.equal(second.delivered, 1);

    const afterSecond = await route(host, 'GET', `/customers/${customerId}`, null, { id: customerId });
    assert.equal(afterSecond.status, 200);
    const secondRow = afterSecond.body as Record<string, unknown>;
    assert.equal(secondRow.email, firstRow.email);
    assert.equal(secondRow.status, 'anonymized');
    assert.equal(secondRow.anonymized_at, firstRow.anonymized_at);
    assert.equal(secondRow.deleted_at, firstRow.deleted_at);
    assert.equal(secondRow.version, firstRow.version);

    const completions = host.emitted().filter((event) => event.name === 'privacy.erasure_completed');
    assert.equal(completions.length, 2);
    assert.deepEqual(
      completions.map((item) => item.payload),
      [
        { request_id: 'r1', plugin: 'customers' },
        { request_id: 'r2', plugin: 'customers' },
      ],
    );
  });
});

test('privacy.erasure_requested for an unknown customer id still emits completion', async () => {
  await withHost(async (host) => {
    const delivery = await emitExternal(host, 'privacy.erasure_requested', {
      request_id: 'r-missing',
      customer_id: '01950000-0000-7000-8000-000000000099',
    });
    assert.equal(delivery.delivered, 1);

    const completions = host.emitted().filter((event) => event.name === 'privacy.erasure_completed');
    assert.equal(completions.length, 1);
    assert.deepEqual(completions[0].payload, { request_id: 'r-missing', plugin: 'customers' });
  });
});
