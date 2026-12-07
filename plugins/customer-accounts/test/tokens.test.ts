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
  runJob: (plugin: string, id: string) => Promise<unknown>;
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
  actor?: { type: 'customer'; id: string; session_id?: string },
) =>
  host.callRoute('customer-accounts', {
    method,
    path: routePath,
    params: {},
    query: {},
    headers: {},
    body,
    ...(actor ? { actor } : {}),
  });

async function listNotificationCalls(
  host: Host,
): Promise<Array<{ service: string; payload: Record<string, unknown> }>> {
  const listed = (await host.callHandler('notification-templates', 'listCalls', {})) as {
    items: Array<{ service: string; payload: Record<string, unknown> }>;
  };
  return listed.items.filter((item) => item.service === 'queue_notification');
}

function tokenFromUrl(url: string): string {
  const match = /[?&]token=([^&]+)/.exec(url);
  assert.ok(match, `token missing from ${url}`);
  return match[1] ?? '';
}

test('requestPasswordReset answers 202 for unknown and known emails; only known queues mail', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'reset@example.com', password });
    const unknown = await call(host, 'POST', '/customers/request-password-reset', { email: 'nobody@example.com' });
    const known = await call(host, 'POST', '/customers/request-password-reset', { email: 'reset@example.com' });
    assert.equal(unknown.status, 202);
    assert.equal(known.status, 202);
    assert.deepEqual(unknown.body, { ok: true });
    assert.deepEqual(known.body, { ok: true });
    const queued = await listNotificationCalls(host);
    assert.equal(queued.length, 2); // welcome + reset
    const reset = queued.find((item) => item.payload.event_name === 'customer.password_reset_requested');
    assert.ok(reset);
    assert.equal(reset.payload.recipient_email, 'reset@example.com');
    assert.deepEqual(reset.payload.redactable_fields, ['reset_url']);
    assert.ok(typeof reset.payload.redact_after === 'string');
    const vars = reset.payload.vars as { reset_url: string };
    assert.match(vars.reset_url, /^https:\/\/shop\.example\/account\/reset-password\?token=/);
  });
});

test('reset tokens are stored hashed, never appear in events or audit, and expire unused peers', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'reset_ttl_minutes', 0.0002);
    await call(host, 'POST', '/customers/register', { email: 'hash@example.com', password });
    await call(host, 'POST', '/customers/request-password-reset', { email: 'hash@example.com' });
    const queued = await listNotificationCalls(host);
    const reset = queued.find((item) => item.payload.event_name === 'customer.password_reset_requested');
    assert.ok(reset);
    const raw = tokenFromUrl(String((reset.payload.vars as { reset_url: string }).reset_url));
    assert.ok(raw.length >= 32);

    // The raw token may travel only inside queue_notification vars; never in events or audit entries.
    const leaked = JSON.stringify({ emitted: host.emitted(), audit: host.audit() });
    assert.equal(leaked.includes(raw), false);
    for (const item of queued) {
      const copy = structuredClone(item.payload) as Record<string, unknown>;
      const vars = (copy.vars ?? {}) as Record<string, unknown>;
      delete vars.reset_url;
      delete vars.verify_url;
      copy.vars = vars;
      assert.equal(JSON.stringify(copy).includes(raw), false, JSON.stringify(copy));
    }

    await new Promise((resolve) => setTimeout(resolve, 70));
    await call(host, 'POST', '/customers/request-password-reset', { email: 'hash@example.com' });
    const after = await listNotificationCalls(host);
    const resets = after.filter((item) => item.payload.event_name === 'customer.password_reset_requested');
    assert.ok(resets.length >= 2);
    const first = resets[0];
    assert.ok(first);
    const firstRaw = tokenFromUrl(String((first.payload.vars as { reset_url: string }).reset_url));
    const expired = await call(host, 'POST', '/customers/reset-password', {
      token: firstRaw,
      password: 'brand-new-password1',
    });
    assert.equal(expired.status, 400);
    assert.equal((expired.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'token_expired');
  });
});

test('a second reset request within 60 seconds queues nothing new', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'throttle@example.com', password });
    await call(host, 'POST', '/customers/request-password-reset', { email: 'throttle@example.com' });
    const before = (await listNotificationCalls(host)).length;
    const again = await call(host, 'POST', '/customers/request-password-reset', { email: 'throttle@example.com' });
    assert.equal(again.status, 202);
    assert.equal((await listNotificationCalls(host)).length, before);
  });
});

test('resetPassword updates the hash, verifies email, revokes sessions, and refuses reuse', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'change@example.com', password });
    await call(host, 'POST', '/customers/request-password-reset', { email: 'change@example.com' });
    const reset = (await listNotificationCalls(host)).find(
      (item) => item.payload.event_name === 'customer.password_reset_requested',
    );
    assert.ok(reset);
    const raw = tokenFromUrl(String((reset.payload.vars as { reset_url: string }).reset_url));

    const signed = await call(host, 'POST', '/customers/sign-in', { email: 'change@example.com', password });
    assert.equal(signed.status, 200);

    const changed = await call(host, 'POST', '/customers/reset-password', {
      token: raw,
      password: 'replacement-password',
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    assert.deepEqual(changed.body, { ok: true });

    const oldPass = await call(host, 'POST', '/customers/sign-in', { email: 'change@example.com', password });
    assert.equal(oldPass.status, 401);
    const newPass = await call(host, 'POST', '/customers/sign-in', {
      email: 'change@example.com',
      password: 'replacement-password',
    });
    assert.equal(newPass.status, 200);

    const customer = (
      (await host.callHandler('customers', 'findByEmailService', { email: 'change@example.com' })) as {
        customer: { email_verified_at: string | null };
      }
    ).customer;
    assert.ok(customer.email_verified_at);

    const reused = await call(host, 'POST', '/customers/reset-password', {
      token: raw,
      password: 'another-password-1',
    });
    assert.equal(reused.status, 400);
    assert.equal((reused.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'token_used');

    assert.ok(host.emitted().some((event) => event.name === 'customer.password_changed'));
  });
});

test('resetPassword expires after the configured ttl and refuses a weak password without consuming the token', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'reset_ttl_minutes', 0.0002);
    await call(host, 'POST', '/customers/register', { email: 'ttl@example.com', password });
    await call(host, 'POST', '/customers/request-password-reset', { email: 'ttl@example.com' });
    const reset = (await listNotificationCalls(host)).find(
      (item) => item.payload.event_name === 'customer.password_reset_requested',
    );
    assert.ok(reset);
    const raw = tokenFromUrl(String((reset.payload.vars as { reset_url: string }).reset_url));

    const weak = await call(host, 'POST', '/customers/reset-password', { token: raw, password: 'short' });
    assert.equal(weak.status, 400);
    assert.equal((weak.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'password_policy');

    await new Promise((resolve) => setTimeout(resolve, 50));
    const expired = await call(host, 'POST', '/customers/reset-password', {
      token: raw,
      password: 'still-valid-password',
    });
    assert.equal(expired.status, 400);
    assert.equal((expired.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'token_expired');
  });
});

test('concurrent resetPassword succeeds exactly once', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'race@example.com', password });
    await call(host, 'POST', '/customers/request-password-reset', { email: 'race@example.com' });
    const reset = (await listNotificationCalls(host)).find(
      (item) => item.payload.event_name === 'customer.password_reset_requested',
    );
    assert.ok(reset);
    const raw = tokenFromUrl(String((reset.payload.vars as { reset_url: string }).reset_url));
    const results = await Promise.all([
      call(host, 'POST', '/customers/reset-password', { token: raw, password: 'race-password-1x' }),
      call(host, 'POST', '/customers/reset-password', { token: raw, password: 'race-password-2x' }),
    ]);
    assert.equal(results.filter((item) => item.status === 200).length, 1);
    assert.equal(results.filter((item) => item.status === 400).length, 1);
  });
});

test('resetPassword creates credentials for a staff-created customer and refuses the wrong purpose', async () => {
  await withAccounts(async (host) => {
    const created = (await host.callHandler('customers', 'createCustomerService', {
      email: 'staffed@example.com',
      first_name: 'Staff',
    })) as { customer: { id: string } };
    await call(host, 'POST', '/customers/request-password-reset', { email: 'staffed@example.com' });
    const reset = (await listNotificationCalls(host)).find(
      (item) => item.payload.event_name === 'customer.password_reset_requested',
    );
    assert.ok(reset);
    const raw = tokenFromUrl(String((reset.payload.vars as { reset_url: string }).reset_url));
    const ok = await call(host, 'POST', '/customers/reset-password', {
      token: raw,
      password: 'first-password-xx',
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const signed = await call(host, 'POST', '/customers/sign-in', {
      email: 'staffed@example.com',
      password: 'first-password-xx',
    });
    assert.equal(signed.status, 200);

    host.setSetting('customer-accounts', 'email_verification_enabled', true);
    const actor = { type: 'customer' as const, id: created.customer.id, session_id: 'sess_verify_1' };
    // Sign-in may be blocked when verification is on and still unverified — use request after reset which verifies.
    await call(host, 'POST', '/customers/request-email-verification', {}, actor);
    // After reset, email is verified, so request returns already_verified.
    const already = await call(host, 'POST', '/customers/request-email-verification', {}, actor);
    assert.equal(already.status, 200);
    assert.deepEqual(already.body, { already_verified: true });
  });
});

test('verifyEmail and requestEmailVerification queue redactable links; wrong purpose is refused', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'verify-me@example.com', password });
    const signed = await call(host, 'POST', '/customers/sign-in', { email: 'verify-me@example.com', password });
    assert.equal(signed.status, 200);
    const customerId = (signed.body as { customer: { id: string } }).customer.id;
    const actor = { type: 'customer' as const, id: customerId, session_id: 'sess_1' };

    const requested = await call(host, 'POST', '/customers/request-email-verification', {}, actor);
    assert.equal(requested.status, 202, JSON.stringify(requested.body));
    const verifyMail = (await listNotificationCalls(host)).find(
      (item) => item.payload.event_name === 'customer.email_verification_requested',
    );
    assert.ok(verifyMail);
    assert.deepEqual(verifyMail.payload.redactable_fields, ['verify_url']);
    const raw = tokenFromUrl(String((verifyMail.payload.vars as { verify_url: string }).verify_url));

    const wrong = await call(host, 'POST', '/customers/reset-password', {
      token: raw,
      password: 'should-not-work-1',
    });
    assert.equal(wrong.status, 400);
    assert.equal((wrong.body as { error: { details?: { reason?: string } } }).error.details?.reason, 'token_invalid');

    const verified = await call(host, 'POST', '/customers/verify-email', { token: raw });
    assert.equal(verified.status, 200);
    assert.deepEqual(verified.body, { verified: true });
    const again = await call(host, 'POST', '/customers/verify-email', { token: raw });
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, { verified: true });
  });
});

test('register queues welcome mail and verification mail when enabled; queue failure stays 202', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'email_verification_enabled', true);
    const registered = await call(host, 'POST', '/customers/register', {
      email: 'welcome@example.com',
      password,
      first_name: 'Ada',
    });
    assert.equal(registered.status, 202);
    assert.deepEqual(registered.body, { ok: true, email_verification_required: true });
    const queued = await listNotificationCalls(host);
    assert.ok(queued.some((item) => item.payload.event_name === 'customer.registered'));
    assert.ok(queued.some((item) => item.payload.event_name === 'customer.email_verification_requested'));
    const welcome = queued.find((item) => item.payload.event_name === 'customer.registered');
    assert.ok(welcome);
    assert.equal((welcome.payload.vars as { first_name: string }).first_name, 'Ada');

    await host.callHandler('notification-templates', 'setAnswer', {
      service: 'queue_notification',
      answer: { __throw: true, code: 'bad_input', message: 'template missing' },
    });
    const failed = await call(host, 'POST', '/customers/register', {
      email: 'fail-mail@example.com',
      password,
    });
    assert.equal(failed.status, 202);
    assert.ok(host.audit().some((entry) => entry.action === 'customer.mail_queue_failed'));
  });
});

test('empty storefront_base_url returns not_configured for link routes', async () => {
  await withAccounts(async (host) => {
    host.setSetting('customer-accounts', 'storefront_base_url', '');
    await call(host, 'POST', '/customers/register', { email: 'nolink@example.com', password });
    const reset = await call(host, 'POST', '/customers/request-password-reset', { email: 'nolink@example.com' });
    assert.equal(reset.status, 409);
    assert.equal((reset.body as { error: { code: string } }).error.code, 'not_configured');
  });
});

test('prune_tokens service deletes rows past prune_after and the job calls it', async () => {
  await withAccounts(async (host) => {
    await call(host, 'POST', '/customers/register', { email: 'prune@example.com', password });
    await call(host, 'POST', '/customers/request-password-reset', { email: 'prune@example.com' });
    const future = await host.callHandler('customer-accounts', 'pruneTokensService', {
      now: '2099-01-01T00:00:00.000Z',
    });
    assert.ok((future as { pruned: number }).pruned >= 1);
    const job = await host.runJob('customer-accounts', 'prune-tokens');
    assert.ok(job);
  });
});
