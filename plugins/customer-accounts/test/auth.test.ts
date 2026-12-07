import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestkitAdapter } from '#sdk/conformance';
import { dependencyStubs } from './stubs.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginDir = path.resolve(here, '..');
const customersDir = path.resolve(here, '../../customers');

type Host = Awaited<ReturnType<ReturnType<typeof createTestkitAdapter>['create']>>;

async function withAccounts(run: (host: Host) => Promise<void>) {
  const host = await createTestkitAdapter().create();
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
  headers: Record<string, string> = {},
) =>
  host.callRoute('customer-accounts', {
    method,
    path: routePath,
    params: {},
    query: {},
    headers,
    body,
  });

const password = 'correct-horse-battery';

test('register creates a customer for a new email and returns 202 without a password field', async () => {
  await withAccounts(async (host) => {
    const answer = await call(host, 'POST', '/customers/register', {
      email: '  Ada@Example.COM ',
      password,
      first_name: 'Ada',
    });
    assert.equal(answer.status, 202, JSON.stringify(answer.body));
    assert.deepEqual(answer.body, { ok: true, email_verification_required: false });

    const found = (await host.callHandler('customers', 'findByEmailService', {
      email: 'ada@example.com',
    })) as { customer: Record<string, unknown> | null };
    assert.ok(found.customer);
    assert.equal(found.customer.email, 'ada@example.com');
    assert.equal('password' in found.customer, false);
    assert.equal('password_hash' in found.customer, false);
  });
});

test('register with an existing email returns the same 202 and creates nothing', async () => {
  await withAccounts(async (host) => {
    const first = await call(host, 'POST', '/customers/register', {
      email: 'dup@example.com',
      password,
    });
    assert.equal(first.status, 202);
    const again = await call(host, 'POST', '/customers/register', {
      email: 'DUP@example.com',
      password: 'another-long-password',
      first_name: 'Other',
    });
    assert.equal(again.status, 202);
    assert.deepEqual(again.body, first.body);

    const listed = await host.callHandler('customers', 'findByEmailService', { email: 'dup@example.com' });
    assert.equal((listed as { customer: { first_name: string | null } }).customer?.first_name, null);
  });
});

test('register rejects a short password and a malformed email', async () => {
  await withAccounts(async (host) => {
    const short = await call(host, 'POST', '/customers/register', {
      email: 'short@example.com',
      password: '12345678901',
    });
    assert.equal(short.status, 400);
    assert.equal((short.body as { error: { code: string; details?: { reason?: string } } }).error.code, 'bad_input');
    assert.equal((short.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'password_policy');

    const missing = await host.callHandler('customers', 'findByEmailService', { email: 'short@example.com' });
    assert.equal((missing as { customer: unknown }).customer, null);

    const badEmail = await call(host, 'POST', '/customers/register', {
      email: 'not-an-email',
      password,
    });
    assert.equal(badEmail.status, 400);
  });
});

test('sign-in happy path returns the customer and a host-issued HttpOnly SameSite=Lax cookie', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'login@example.com', password, first_name: 'Ada' });
    const signed = await call(host, 'POST', '/customers/sign-in', {
      email: 'login@example.com',
      password,
    });
    assert.equal(signed.status, 200, JSON.stringify(signed.body));
    const body = signed.body as { customer: { email: string; first_name: string } };
    assert.equal(body.customer.email, 'login@example.com');
    assert.equal(body.customer.first_name, 'Ada');
    const cookie = signed.headers?.['set-cookie'];
    assert.ok(cookie, 'set-cookie header missing');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
  });
});

test('sign-in wrong password and unknown email return the same unauthenticated answer', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'known@example.com', password });
    const wrong = await call(host, 'POST', '/customers/sign-in', {
      email: 'known@example.com',
      password: 'wrong-password-xx',
    });
    const unknown = await call(host, 'POST', '/customers/sign-in', {
      email: 'nobody@example.com',
      password,
    });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.deepEqual((wrong.body as { error: unknown }).error, (unknown.body as { error: unknown }).error);
    assert.equal(
      (wrong.body as { error: { details?: { reason?: string } } }).error.details?.reason,
      'invalid_credentials',
    );
    assert.equal(wrong.headers?.['set-cookie'], undefined);
    assert.equal(unknown.headers?.['set-cookie'], undefined);
  });
});

test('sign-in with verification enabled refuses an unverified customer without a cookie', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'email_verification_enabled', true);
    await call(host, 'POST', '/customers/register', { email: 'verify@example.com', password });
    const signed = await call(host, 'POST', '/customers/sign-in', {
      email: 'verify@example.com',
      password,
    });
    assert.equal(signed.status, 403);
    assert.equal((signed.body as { error: { code: string } }).error.code, 'forbidden');
    assert.equal(
      (signed.body as { error: { details?: { reason?: string } } }).error.details?.reason,
      'email_not_verified',
    );
    assert.equal(signed.headers?.['set-cookie'], undefined);
  });
});

test('sign-in lockout answers like a wrong password and does not extend during lockout', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'max_failed_sign_ins', 3);
    host.setSetting('customer-accounts', 'lockout_minutes', 15);
    await call(host, 'POST', '/customers/register', { email: 'lock@example.com', password });

    for (let i = 0; i < 3; i += 1) {
      const failed = await call(host, 'POST', '/customers/sign-in', {
        email: 'lock@example.com',
        password: 'wrong-password-xx',
      });
      assert.equal(failed.status, 401);
    }

    const lockedRight = await call(host, 'POST', '/customers/sign-in', {
      email: 'lock@example.com',
      password,
    });
    const lockedWrong = await call(host, 'POST', '/customers/sign-in', {
      email: 'lock@example.com',
      password: 'still-wrong-pass',
    });
    assert.equal(lockedRight.status, 401);
    assert.equal(lockedWrong.status, 401);
    assert.deepEqual((lockedRight.body as { error: unknown }).error, (lockedWrong.body as { error: unknown }).error);
    assert.equal(lockedRight.headers?.['set-cookie'], undefined);
  });
});

test('a successful sign-in resets the failed-attempt counter', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'max_failed_sign_ins', 3);
    await call(host, 'POST', '/customers/register', { email: 'reset-counter@example.com', password });

    for (let i = 0; i < 2; i += 1) {
      const failed = await call(host, 'POST', '/customers/sign-in', {
        email: 'reset-counter@example.com',
        password: 'wrong-password-xx',
      });
      assert.equal(failed.status, 401);
    }

    const ok = await call(host, 'POST', '/customers/sign-in', {
      email: 'reset-counter@example.com',
      password,
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));

    for (let i = 0; i < 2; i += 1) {
      const failed = await call(host, 'POST', '/customers/sign-in', {
        email: 'reset-counter@example.com',
        password: 'wrong-password-xx',
      });
      assert.equal(failed.status, 401);
    }

    const stillOk = await call(host, 'POST', '/customers/sign-in', {
      email: 'reset-counter@example.com',
      password,
    });
    assert.equal(stillOk.status, 200, JSON.stringify(stillOk.body));
  });
});
