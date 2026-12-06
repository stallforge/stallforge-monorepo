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

test('create, get, put and delete a customer; duplicate email is conflict', async () => {
  await withHost(async (host) => {
    const created = await route(host, 'POST', '/customers', {
      email: ' Ada@Example.COM ',
      first_name: 'Ada',
      last_name: 'Lovelace',
      phone: '+44',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const customer = created.body as {
      id: string;
      email: string;
      first_name: string;
      last_name: string;
      phone: string;
      status: string;
    };
    assert.equal(customer.email, 'ada@example.com');
    assert.equal(customer.first_name, 'Ada');
    assert.equal(customer.status, 'active');

    const got = await route(host, 'GET', `/customers/${customer.id}`, null, { id: customer.id });
    assert.equal(got.status, 200);
    assert.equal((got.body as { id: string }).id, customer.id);

    const updated = await route(
      host,
      'PUT',
      `/customers/${customer.id}`,
      { first_name: 'Augusta', last_name: 'Lovelace' },
      { id: customer.id },
    );
    assert.equal(updated.status, 200);
    assert.equal((updated.body as { first_name: string }).first_name, 'Augusta');

    const duplicate = await route(host, 'POST', '/customers', { email: 'ada@example.com' });
    assert.equal(duplicate.status, 409);
    assert.equal((duplicate.body as { error?: { code?: string } }).error?.code, 'conflict');

    const deleted = await route(host, 'DELETE', `/customers/${customer.id}`, null, { id: customer.id });
    assert.equal(deleted.status, 200);
    assert.equal((deleted.body as { deleted: boolean }).deleted, true);

    const missing = await route(host, 'GET', `/customers/${customer.id}`, null, { id: customer.id });
    assert.equal(missing.status, 404);
  });
});

test('addresses belong to a customer with a formatted snapshot; delete removes them in one batch', async () => {
  await withHost(async (host) => {
    const created = await route(host, 'POST', '/customers', { email: 'guest-keeper@example.com' });
    assert.equal(created.status, 201);
    const customerId = (created.body as { id: string }).id;

    const address = await route(
      host,
      'POST',
      `/customers/${customerId}/addresses`,
      {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main St',
        city: 'Sacramento',
        region: 'US-CA',
        postal_code: '95814',
        country: 'US',
      },
      { id: customerId },
    );
    assert.equal(address.status, 201, JSON.stringify(address.body));
    const row = address.body as { id: string; formatted: string; country: string; customer_id: string };
    assert.equal(row.customer_id, customerId);
    assert.equal(row.country, 'US');
    assert.match(row.formatted, /Ada Lovelace/);
    assert.match(row.formatted, /Sacramento US-CA 95814/);

    const listed = await route(host, 'GET', `/customers/${customerId}/addresses`, null, { id: customerId });
    assert.equal(listed.status, 200);
    assert.equal((listed.body as { items: unknown[] }).items.length, 1);

    const deleted = await route(host, 'DELETE', `/customers/${customerId}`, null, { id: customerId });
    assert.equal(deleted.status, 200);

    const addressesGone = await route(host, 'GET', `/customers/${customerId}/addresses`, null, {
      id: customerId,
    });
    assert.equal(addressesGone.status, 404);
    assert.equal((addressesGone.body as { error?: { code?: string } }).error?.code, 'not_found');
  });
});

test('validate_address and match_email work with no customer row', async () => {
  await withHost(async (host) => {
    const validated = await host.callHandler('customers', 'validateAddressService', {
      address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main',
        city: 'Paris',
        postal_code: '75001',
        country: 'FR',
      },
    });
    assert.equal((validated as { address: { country: string } }).address.country, 'FR');
    assert.ok(typeof (validated as { formatted: string }).formatted === 'string');

    const match = await host.callHandler('customers', 'matchEmail', {
      a: ' Ada@Example.com ',
      b: 'ada@example.com',
    });
    assert.equal((match as { matched: boolean }).matched, true);

    const mismatch = await host.callHandler('customers', 'matchEmail', {
      a: 'a@example.com',
      b: 'bb@example.com',
    });
    assert.equal((mismatch as { matched: boolean }).matched, false);

    const listed = await route(host, 'GET', '/customers');
    assert.equal(listed.status, 200);
    assert.equal((listed.body as { items: unknown[] }).items.length, 0);
  });
});

test('POST /addresses/validate validates a guest address with no customer', async () => {
  await withHost(async (host) => {
    const answer = await route(host, 'POST', '/addresses/validate', {
      address: {
        first_name: 'Ada',
        last_name: 'Lovelace',
        line1: '1 Main',
        city: 'Berlin',
        postal_code: '10115',
        country: 'DE',
      },
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.equal((answer.body as { address: { country: string } }).address.country, 'DE');
  });
});
