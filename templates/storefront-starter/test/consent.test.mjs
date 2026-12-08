import assert from 'node:assert/strict';
import test from 'node:test';
import { buildConsent, orderingAllowed } from '../src/lib/consent.ts';

const policy = (over = {}) => ({
  consent_required: true,
  policy_version: '2026-01',
  terms_url: 'https://shop.example.test/terms',
  privacy_url: 'https://shop.example.test/privacy',
  marketing_offered: false,
  ...over,
});

test('consent carries the version the visitor saw', () => {
  assert.deepEqual(buildConsent({ policy: policy(), termsChecked: true, marketingChecked: false }), {
    terms: { accepted: true, policy_version: '2026-01' },
  });
});

test('unchecked terms refuse before any request', () => {
  assert.deepEqual(buildConsent({ policy: policy(), termsChecked: false, marketingChecked: true }), {
    error: 'terms_required',
  });
});

test('marketing is sent only when offered and checked', () => {
  assert.equal(
    buildConsent({ policy: policy({ marketing_offered: true }), termsChecked: true, marketingChecked: true }).marketing,
    true,
  );
  assert.equal(
    'marketing' in
      buildConsent({ policy: policy({ marketing_offered: true }), termsChecked: true, marketingChecked: false }),
    false,
  );
  assert.equal(
    'marketing' in
      buildConsent({ policy: policy({ marketing_offered: false }), termsChecked: true, marketingChecked: true }),
    false,
  );
});

test('no policy version means no consent is sent', () => {
  assert.equal(
    buildConsent({
      policy: policy({ consent_required: false, policy_version: '' }),
      termsChecked: false,
      marketingChecked: false,
    }),
    undefined,
  );
});

test('production with no policy version refuses with policy_not_set', () => {
  const unset = policy({ consent_required: false, policy_version: '' });
  assert.deepEqual(orderingAllowed({ policy: unset, nodeEnv: 'production' }), {
    allowed: false,
    reason: 'policy_not_set',
  });
  assert.deepEqual(orderingAllowed({ policy: unset, nodeEnv: 'development' }), { allowed: true });
  assert.deepEqual(orderingAllowed({ policy: policy(), nodeEnv: 'production' }), { allowed: true });
});
