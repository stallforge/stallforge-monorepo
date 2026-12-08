import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startAttempt } from '../src/attempt.ts';
import { parseConsent, readPolicy } from '../src/consent.ts';
import { withRouteHost } from './support/route-host.ts';
import { stubCtx } from './support/stub-ctx.ts';

const NOW = () => new Date('2026-01-02T03:04:05.000Z');
const accepted = (version: string) => ({ terms: { accepted: true, policy_version: version } });
const reasonOf = (error: unknown) => (error as { details?: { reason?: string } }).details?.reason;
const codeOf = (error: unknown) => (error as { code?: string }).code;

describe('parseConsent', () => {
  test('a store with no policy version takes no consent and accepts none', async () => {
    const s = stubCtx();
    assert.equal(await parseConsent(s.sdk, undefined), null);
    assert.deepEqual(await parseConsent(s.sdk, accepted('anything'), NOW), {
      terms_version: 'anything',
      terms_at: '2026-01-02T03:04:05.000Z',
      marketing: false,
    });
  });

  test('a store with a policy version refuses each bad shape with its reason', async () => {
    const s = stubCtx({ settings: { policy_version: '2026-01', marketing_consent_enabled: false } });
    await assert.rejects(
      parseConsent(s.sdk, undefined),
      (e) => codeOf(e) === 'bad_input' && reasonOf(e) === 'consent_required',
    );
    await assert.rejects(
      parseConsent(s.sdk, { terms: { accepted: false, policy_version: '2026-01' } }),
      (e) => codeOf(e) === 'bad_input' && reasonOf(e) === 'terms_not_accepted',
    );
    await assert.rejects(
      parseConsent(s.sdk, accepted('2025-12')),
      (e) =>
        codeOf(e) === 'conflict' &&
        reasonOf(e) === 'policy_changed' &&
        (e as { details: { policy_version: string } }).details.policy_version === '2026-01',
    );
    await assert.rejects(
      parseConsent(s.sdk, { ...accepted('2026-01'), marketing: true }),
      (e) => codeOf(e) === 'bad_input' && reasonOf(e) === 'marketing_not_offered',
    );
    await assert.rejects(parseConsent(s.sdk, { ...accepted('2026-01'), extra: 1 }), (e) => codeOf(e) === 'bad_input');
    await assert.rejects(
      parseConsent(s.sdk, { terms: { accepted: true, policy_version: '2026-01', extra: 1 } }),
      (e) => codeOf(e) === 'bad_input',
    );
    await assert.rejects(
      parseConsent(s.sdk, { terms: { accepted: true, policy_version: 'x'.repeat(65) } }),
      (e) => codeOf(e) === 'bad_input',
    );
  });

  test('a marketing choice is stored only when the store offers it', async () => {
    const s = stubCtx({ settings: { policy_version: '2026-01', marketing_consent_enabled: true } });
    const record = await parseConsent(s.sdk, { ...accepted('2026-01'), marketing: true }, NOW);
    assert.equal(record?.marketing, true);
  });

  test('a marketing setting that is not exactly true reads as not offered', async () => {
    const s = stubCtx({ settings: { policy_version: '2026-01', marketing_consent_enabled: 'true' } });
    assert.equal((await readPolicy(s.sdk)).marketing_offered, false);
  });
});

describe('startAttempt stores the consent once', () => {
  test('the first consent stays when a retry sends another', async () => {
    const s = stubCtx();
    const base = { attempt_id: 'att-1', cart_id: 'cart-1', payments: [{ provider: 'p', amount: null }] };
    const first = await parseConsent(s.sdk, accepted('2026-01'), NOW);
    await startAttempt(s.sdk, { ...base, consent: first });
    const second = await parseConsent(s.sdk, accepted('2026-02'), NOW);
    await startAttempt(s.sdk, { ...base, consent: second });
    const row = (await s.rows('checkout_attempts')).find((item) => item.attempt_id === 'att-1');
    assert.equal(row?.consent_terms_version, '2026-01');
    assert.equal(row?.consent_marketing, false);
  });

  test('no consent leaves the three columns null', async () => {
    const s = stubCtx();
    await startAttempt(s.sdk, { attempt_id: 'att-2', cart_id: 'cart-1', payments: [{ provider: 'p', amount: null }] });
    const row = (await s.rows('checkout_attempts')).find((item) => item.attempt_id === 'att-2');
    assert.equal(row?.consent_terms_version, null);
    assert.equal(row?.consent_terms_at, null);
    assert.equal(row?.consent_marketing, null);
  });
});

describe('storefront routes', () => {
  test('a start with consent places an order that carries the same three values', async () => {
    await withRouteHost(async ({ host, cartId, call }) => {
      host.setSetting('orders', 'policy_version', '2026-01');
      const started = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        { cart_id: cartId, payment: { provider: 'payment-manual' }, consent: accepted('2026-01') },
        { 'idempotency-key': 'consent-1' },
      );
      assert.equal(started.status, 201, JSON.stringify(started.body));
      const done = await call(
        'orders',
        'POST',
        '/store/checkout/complete',
        { attempt_id: 'consent-1', payment: { token: 'tok_ok' } },
        { 'idempotency-key': 'consent-1-complete' },
      );
      assert.equal(done.status, 201, JSON.stringify(done.body));
      const order = await call('orders', 'GET', `/orders/${(done.body as { id: string }).id}`, null);
      assert.equal((order.body as { consent_terms_version: string }).consent_terms_version, '2026-01');
      assert.equal(typeof (order.body as { consent_terms_at: string }).consent_terms_at, 'string');
      assert.equal((order.body as { consent_marketing: boolean }).consent_marketing, false);
      assert.deepEqual(Object.keys(done.body as object).sort(), [
        'currency',
        'id',
        'number',
        'payment_state',
        'shipping_total',
        'state',
        'subtotal',
        'tax_total',
        'total',
      ]);
    });
  });

  test('a start without consent is refused and a later start with the same key succeeds', async () => {
    await withRouteHost(async ({ host, cartId, call }) => {
      host.setSetting('orders', 'policy_version', '2026-01');
      const body = { cart_id: cartId, payment: { provider: 'payment-manual' } };
      const refused = await call('orders', 'POST', '/store/checkout/start', body, {
        'idempotency-key': 'consent-2',
      });
      assert.equal(refused.status, 400);
      assert.equal((refused.body as { error: { code: string } }).error.code, 'bad_input');
      assert.equal(
        (refused.body as { error: { details?: { reason?: string } } }).error.details?.reason,
        'consent_required',
      );
      const ok = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        { ...body, consent: accepted('2026-01') },
        { 'idempotency-key': 'consent-2' },
      );
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
    });
  });

  test('a retry keeps the first consent after the policy version changes', async () => {
    await withRouteHost(async ({ host, cartId, call }) => {
      host.setSetting('orders', 'policy_version', '2026-01');
      const body = {
        cart_id: cartId,
        payment: { provider: 'payment-manual' },
        consent: accepted('2026-01'),
      };
      const first = await call('orders', 'POST', '/store/checkout/start', body, {
        'idempotency-key': 'consent-retry',
      });
      assert.equal(first.status, 201, JSON.stringify(first.body));
      host.setSetting('orders', 'policy_version', '2026-02');
      const retry = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        { ...body, consent: accepted('2026-01') },
        { 'idempotency-key': 'consent-retry' },
      );
      assert.equal(retry.status, 201, JSON.stringify(retry.body));
      const done = await call(
        'orders',
        'POST',
        '/store/checkout/complete',
        { attempt_id: 'consent-retry', payment: { token: 'tok_ok' } },
        { 'idempotency-key': 'consent-retry-complete' },
      );
      assert.equal(done.status, 201, JSON.stringify(done.body));
      const order = await call('orders', 'GET', `/orders/${(done.body as { id: string }).id}`, null);
      assert.equal((order.body as { consent_terms_version: string }).consent_terms_version, '2026-01');
    });
  });

  test('a new attempt after a policy change must accept the new version', async () => {
    await withRouteHost(async ({ host, cartId, call }) => {
      host.setSetting('orders', 'policy_version', '2026-02');
      const refused = await call(
        'orders',
        'POST',
        '/store/checkout/start',
        {
          cart_id: cartId,
          payment: { provider: 'payment-manual' },
          consent: accepted('2026-01'),
        },
        { 'idempotency-key': 'consent-new' },
      );
      assert.equal(refused.status, 409);
      assert.equal((refused.body as { error: { code: string } }).error.code, 'conflict');
      assert.equal(
        (refused.body as { error: { details?: { reason?: string; policy_version?: string } } }).error.details?.reason,
        'policy_changed',
      );
      assert.equal(
        (refused.body as { error: { details?: { policy_version?: string } } }).error.details?.policy_version,
        '2026-02',
      );
    });
  });

  test('the staff checkout route refuses a consent key', async () => {
    await withRouteHost(async ({ call, cartId }) => {
      const answer = await call(
        'orders',
        'POST',
        '/checkout',
        {
          cart_id: cartId,
          payment: { provider: 'payment-manual', token: 'tok_ok' },
          consent: accepted('2026-01'),
        },
        { 'idempotency-key': 'staff-1' },
      );
      assert.equal(answer.status, 400);
    });
  });

  test('the policy route answers exactly five fields and follows the settings', async () => {
    await withRouteHost(async ({ host, call }) => {
      const before = await call('orders', 'GET', '/store/checkout/policy', null);
      assert.equal(before.status, 200, JSON.stringify(before.body));
      assert.deepEqual(Object.keys(before.body as object).sort(), [
        'consent_required',
        'marketing_offered',
        'policy_version',
        'privacy_url',
        'terms_url',
      ]);
      assert.equal((before.body as { consent_required: boolean }).consent_required, false);
      host.setSetting('orders', 'policy_version', '2026-01');
      host.setSetting('orders', 'marketing_consent_enabled', true);
      const after = await call('orders', 'GET', '/store/checkout/policy', null);
      assert.equal((after.body as { policy_version: string }).policy_version, '2026-01');
      assert.equal((after.body as { marketing_offered: boolean }).marketing_offered, true);
      assert.equal((after.body as { consent_required: boolean }).consent_required, true);
    });
  });
});
