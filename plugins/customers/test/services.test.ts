import assert from 'node:assert/strict';
import fs from 'node:fs';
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

async function callService<T = unknown>(host: Host, serviceName: string, input: unknown): Promise<T> {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as {
    services?: Array<{ name: string; handler: string }>;
  };
  const entry = (manifest.services ?? []).find((item) => item.name === serviceName);
  assert.ok(entry, `service ${serviceName} must be declared in plugin.json`);
  return (await host.callHandler('customers', entry.handler, input)) as T;
}

const sampleAddress = (over: Record<string, unknown> = {}) => ({
  first_name: 'Ada',
  last_name: 'Lovelace',
  line1: '10 Downing St',
  city: 'London',
  postal_code: 'SW1A 2AA',
  country: 'GB',
  ...over,
});

test('create_customer stores lowercased email, defaults active, returns safe view, and rejects duplicates', async () => {
  await withHost(async (host) => {
    const res = await callService<{ customer: Record<string, unknown> }>(host, 'create_customer', {
      email: '  Ada.Lovelace@Example.COM  ',
      first_name: 'Ada',
      last_name: 'Lovelace',
      phone: '+44 20 7946 0958',
      marketing_opt_in: true,
    });
    assert.equal(res.customer.email, 'ada.lovelace@example.com');
    assert.equal(res.customer.first_name, 'Ada');
    assert.equal(res.customer.last_name, 'Lovelace');
    assert.equal(res.customer.phone, '+44 20 7946 0958');
    assert.equal(res.customer.status, 'active');
    assert.equal(res.customer.email_verified_at, null);
    assert.equal(res.customer.marketing_opt_in, true);
    assert.deepEqual(Object.keys(res.customer).sort(), [
      'email',
      'email_verified_at',
      'first_name',
      'id',
      'last_name',
      'marketing_opt_in',
      'phone',
      'status',
    ]);

    await assert.rejects(
      () => callService(host, 'create_customer', { email: 'ADA.LOVELACE@example.com' }),
      (error: { code?: string }) => error.code === 'conflict',
    );
  });
});

test('create_customer rejects unknown keys, malformed email, and over-long names with bad_input', async () => {
  await withHost(async (host) => {
    for (const bad of [
      { email: 'ok@example.com', status: 'vip' },
      { email: 'ok@example.com', extra: 1 },
      { email: 'not-an-email' },
      { email: 'a@b@c.com' },
      { email: 'ok@example.com', first_name: 'x'.repeat(201) },
      { email: 'ok@example.com', last_name: 'y'.repeat(201) },
      { email: 'ok@example.com', phone: '1'.repeat(201) },
      { email: 'ok@example.com', marketing_opt_in: 'yes' },
    ]) {
      await assert.rejects(
        () => callService(host, 'create_customer', bad),
        (error: { code?: string }) => error.code === 'bad_input',
        JSON.stringify(bad),
      );
    }
  });
});

test('get_customer returns safe view and throws not_found for unknown or anonymized customer', async () => {
  await withHost(async (host) => {
    const { customer } = await callService<{ customer: { id: string } }>(host, 'create_customer', {
      email: 'grace@example.com',
      first_name: 'Grace',
    });

    const got = await callService<{ customer: Record<string, unknown> }>(host, 'get_customer', {
      customer_id: customer.id,
    });
    assert.equal(got.customer.id, customer.id);
    assert.equal(got.customer.email, 'grace@example.com');
    assert.equal(got.customer.first_name, 'Grace');
    assert.equal('version' in got.customer, false);
    assert.equal('anonymized_at' in got.customer, false);

    await assert.rejects(
      () => callService(host, 'get_customer', { customer_id: '01950000-0000-7000-8000-000000000099' }),
      (error: { code?: string }) => error.code === 'not_found',
    );

    await callService(host, 'anonymize_customer', { customer_id: customer.id });

    await assert.rejects(
      () => callService(host, 'get_customer', { customer_id: customer.id }),
      (error: { code?: string }) => error.code === 'not_found',
    );
  });
});

test('find_by_email matches case-insensitively, returns null for unknown/malformed, and skips anonymized', async () => {
  await withHost(async (host) => {
    const { customer } = await callService<{ customer: { id: string } }>(host, 'create_customer', {
      email: 'linus@example.com',
      first_name: 'Linus',
    });

    const found = await callService<{ customer: Record<string, unknown> | null }>(host, 'find_by_email', {
      email: '  LINUS@Example.COM ',
    });
    assert.ok(found.customer);
    assert.equal(found.customer.id, customer.id);
    assert.equal('version' in found.customer, false);

    const unknown = await callService<{ customer: unknown }>(host, 'find_by_email', {
      email: 'nobody@example.com',
    });
    assert.equal(unknown.customer, null);

    for (const bad of ['', 'invalid', 123, null]) {
      const malformed = await callService<{ customer: unknown }>(host, 'find_by_email', { email: bad });
      assert.equal(malformed.customer, null);
    }

    await callService(host, 'anonymize_customer', { customer_id: customer.id });
    const afterErase = await callService<{ customer: unknown }>(host, 'find_by_email', {
      email: 'linus@example.com',
    });
    assert.equal(afterErase.customer, null);
  });
});

test('update_customer updates allowed fields, clears email_verified_at on email change unless set, and rejects status', async () => {
  await withHost(async (host) => {
    const { customer } = await callService<{ customer: { id: string } }>(host, 'create_customer', {
      email: 'old@example.com',
    });

    const verifiedAt = '2026-12-07T10:00:00.000Z';
    const verified = await callService<{ customer: Record<string, unknown> }>(host, 'update_customer', {
      customer_id: customer.id,
      patch: {
        first_name: 'Ada',
        marketing_opt_in: false,
        email_verified_at: verifiedAt,
      },
    });
    assert.equal(verified.customer.first_name, 'Ada');
    assert.equal(verified.customer.marketing_opt_in, false);
    assert.equal(verified.customer.email_verified_at, verifiedAt);

    // Same email keeps email_verified_at intact.
    const sameEmail = await callService<{ customer: Record<string, unknown> }>(host, 'update_customer', {
      customer_id: customer.id,
      patch: { email: 'OLD@example.com' },
    });
    assert.equal(sameEmail.customer.email_verified_at, verifiedAt);

    // Changing email clears email_verified_at unless patch explicitly sets it.
    const changedEmail = await callService<{ customer: Record<string, unknown> }>(host, 'update_customer', {
      customer_id: customer.id,
      patch: { email: 'new@example.com' },
    });
    assert.equal(changedEmail.customer.email, 'new@example.com');
    assert.equal(changedEmail.customer.email_verified_at, null);

    // Changing email while also supplying email_verified_at keeps the provided timestamp.
    const verifiedNew = '2026-12-07T11:30:00.000Z';
    const changedWithVerify = await callService<{ customer: Record<string, unknown> }>(host, 'update_customer', {
      customer_id: customer.id,
      patch: { email: 'final@example.com', email_verified_at: verifiedNew },
    });
    assert.equal(changedWithVerify.customer.email, 'final@example.com');
    assert.equal(changedWithVerify.customer.email_verified_at, verifiedNew);

    for (const badPatch of [
      { status: 'suspended' },
      { unknown: 'field' },
      { email_verified_at: 'not-a-timestamp' },
      { first_name: 'a'.repeat(201) },
    ]) {
      await assert.rejects(
        () => callService(host, 'update_customer', { customer_id: customer.id, patch: badPatch }),
        (error: { code?: string }) => error.code === 'bad_input',
        JSON.stringify(badPatch),
      );
    }
  });
});

test('save_address, list_addresses, and delete_address enforce validation, ownership, single default, and 50-address limit', async () => {
  await withHost(async (host) => {
    const { customer: c1 } = await callService<{ customer: { id: string } }>(host, 'create_customer', {
      email: 'one@example.com',
    });
    const { customer: c2 } = await callService<{ customer: { id: string } }>(host, 'create_customer', {
      email: 'two@example.com',
    });

    await assert.rejects(
      () =>
        callService(host, 'save_address', {
          customer_id: c1.id,
          address: sampleAddress({ country: 'ZZ' }),
        }),
      (error: { code?: string }) => error.code === 'bad_input',
    );

    const first = await callService<{ address: Record<string, unknown> }>(host, 'save_address', {
      customer_id: c1.id,
      address: sampleAddress({ line1: '1 First St' }),
      is_default: true,
    });
    assert.equal(first.address.is_default, true);
    assert.equal('version' in first.address, false);

    const second = await callService<{ address: Record<string, unknown> }>(host, 'save_address', {
      customer_id: c1.id,
      address: sampleAddress({ line1: '2 Second St' }),
      is_default: true,
    });
    assert.equal(second.address.is_default, true);

    const third = await callService<{ address: Record<string, unknown> }>(host, 'save_address', {
      customer_id: c1.id,
      address: sampleAddress({ line1: '3 Third St' }),
    });

    // Update existing own address.
    const updated = await callService<{ address: Record<string, unknown> }>(host, 'save_address', {
      customer_id: c1.id,
      address_id: String(third.address.id),
      address: sampleAddress({ line1: '3 Third Ave' }),
    });
    assert.equal(updated.address.id, third.address.id);
    assert.equal(updated.address.line1, '3 Third Ave');

    // Foreign address_id on save_address or delete_address returns not_found.
    await assert.rejects(
      () =>
        callService(host, 'save_address', {
          customer_id: c2.id,
          address_id: String(first.address.id),
          address: sampleAddress(),
        }),
      (error: { code?: string }) => error.code === 'not_found',
    );
    await assert.rejects(
      () =>
        callService(host, 'delete_address', {
          customer_id: c2.id,
          address_id: String(first.address.id),
        }),
      (error: { code?: string }) => error.code === 'not_found',
    );

    // list_addresses returns default first and exactly one default.
    const listed = await callService<{ items: Array<Record<string, unknown>> }>(host, 'list_addresses', {
      customer_id: c1.id,
    });
    assert.equal(listed.items.length, 3);
    assert.equal(listed.items[0].id, second.address.id);
    assert.equal(listed.items[0].is_default, true);
    assert.equal(listed.items.filter((item) => item.is_default === true).length, 1);

    // Delete own address works.
    const removed = await callService<{ deleted: boolean }>(host, 'delete_address', {
      customer_id: c1.id,
      address_id: String(third.address.id),
    });
    assert.equal(removed.deleted, true);

    // Fill c1 up to 50 addresses, then confirm 51st fails with conflict reason address_limit.
    for (let i = 3; i <= 50; i += 1) {
      await callService(host, 'save_address', {
        customer_id: c1.id,
        address: sampleAddress({ line1: `${i} Limit St` }),
      });
    }
    await assert.rejects(
      () =>
        callService(host, 'save_address', {
          customer_id: c1.id,
          address: sampleAddress({ line1: '51 Overflow St' }),
        }),
      (error: { code?: string; details?: { reason?: string } }) =>
        error.code === 'conflict' && error.details?.reason === 'address_limit',
    );
  });
});

test('anonymize_customer anonymizes once and reports replayed true on repeat', async () => {
  await withHost(async (host) => {
    const { customer } = await callService<{ customer: { id: string } }>(host, 'create_customer', {
      email: 'erase@example.com',
      first_name: 'Erase',
    });
    await callService(host, 'save_address', {
      customer_id: customer.id,
      address: sampleAddress(),
    });

    const first = await callService<{ anonymized: boolean; replayed: boolean }>(host, 'anonymize_customer', {
      customer_id: customer.id,
    });
    assert.deepEqual(first, { anonymized: true, replayed: false });

    const second = await callService<{ anonymized: boolean; replayed: boolean }>(host, 'anonymize_customer', {
      customer_id: customer.id,
    });
    assert.deepEqual(second, { anonymized: true, replayed: true });
  });
});

test('no manifest route handler is also a service handler', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as {
    routes?: Array<{ handler: string }>;
    services?: Array<{ handler: string }>;
  };
  const routeHandlers = new Set((manifest.routes ?? []).map((route) => route.handler));
  const serviceHandlers = (manifest.services ?? []).map((service) => service.handler);
  assert.ok(serviceHandlers.length >= 10);
  for (const handler of serviceHandlers) {
    assert.equal(routeHandlers.has(handler), false, `service handler ${handler} must not be a route handler`);
  }
});

test('customers table columns avoid host-reserved names used by the postgres driver', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')) as {
    tables: Array<{ name: string; columns: Array<{ name: string }> }>;
  };
  const reserved = new Set([
    'id',
    'tenant_id',
    'store_id',
    'version',
    'created_at',
    'updated_at',
    'deleted_at',
    'metadata',
  ]);
  for (const table of manifest.tables) {
    for (const column of table.columns) {
      assert.equal(reserved.has(column.name), false, `${table.name}.${column.name} is reserved`);
    }
  }
});
