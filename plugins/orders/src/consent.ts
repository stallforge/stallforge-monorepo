import type { Plain } from '#sdk';
import type { CheckoutSdk } from './types.ts';

export type ConsentRecord = {
  terms_version: string;
  terms_at: string;
  marketing: boolean;
};

export type PolicyView = {
  consent_required: boolean;
  policy_version: string;
  terms_url: string;
  privacy_url: string;
  marketing_offered: boolean;
};

const fail = (code: string, message: string, details: Record<string, Plain>) =>
  Object.assign(new Error(message), { code, details });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const textSetting = async (sdk: CheckoutSdk, key: string): Promise<string> => {
  const value = await sdk.settings.get(key);
  return typeof value === 'string' ? value.trim() : '';
};

export async function readPolicy(sdk: CheckoutSdk): Promise<PolicyView> {
  const policyVersion = await textSetting(sdk, 'policy_version');
  return {
    consent_required: policyVersion !== '',
    policy_version: policyVersion,
    terms_url: await textSetting(sdk, 'terms_url'),
    privacy_url: await textSetting(sdk, 'privacy_url'),
    marketing_offered: (await sdk.settings.get('marketing_consent_enabled')) === true,
  };
}

/** Returns the record to store, or null when the store takes no consent and none was sent. */
export async function parseConsent(
  sdk: CheckoutSdk,
  raw: unknown,
  now: () => Date = () => new Date(),
): Promise<ConsentRecord | null> {
  const policy = await readPolicy(sdk);
  if (raw === undefined || raw === null) {
    if (policy.consent_required) throw fail('bad_input', 'consent is required', { reason: 'consent_required' });
    return null;
  }
  if (!isRecord(raw)) throw fail('bad_input', 'consent must be an object', { field: 'consent' });
  for (const key of Object.keys(raw)) {
    if (key !== 'terms' && key !== 'marketing') {
      throw fail('bad_input', `consent must not include ${key}`, { field: 'consent' });
    }
  }
  const terms = raw.terms;
  if (!isRecord(terms)) throw fail('bad_input', 'consent.terms must be an object', { field: 'consent.terms' });
  for (const key of Object.keys(terms)) {
    if (key !== 'accepted' && key !== 'policy_version') {
      throw fail('bad_input', `consent.terms must not include ${key}`, { field: 'consent.terms' });
    }
  }
  if (terms.accepted !== true) {
    throw fail('bad_input', 'the terms must be accepted', { reason: 'terms_not_accepted' });
  }
  const version = typeof terms.policy_version === 'string' ? terms.policy_version.trim() : '';
  if (version === '' || version.length > 64) {
    throw fail('bad_input', 'consent.terms.policy_version must be 1 to 64 characters', {
      field: 'consent.terms.policy_version',
    });
  }
  if (policy.consent_required && version !== policy.policy_version) {
    throw fail('conflict', 'the policy changed; review it and accept again', {
      reason: 'policy_changed',
      policy_version: policy.policy_version,
    });
  }
  let marketing = false;
  if (raw.marketing !== undefined) {
    if (typeof raw.marketing !== 'boolean') {
      throw fail('bad_input', 'consent.marketing must be true or false', { field: 'consent.marketing' });
    }
    if (raw.marketing && !policy.marketing_offered) {
      throw fail('bad_input', 'this store does not offer a marketing choice', { reason: 'marketing_not_offered' });
    }
    marketing = raw.marketing;
  }
  return { terms_version: version, terms_at: now().toISOString(), marketing };
}

/**
 * A retry that already holds an attempt keeps the stored consent and skips policy re-validation.
 * Only a new attempt validates the current policy version.
 */
export async function resolveConsent(
  sdk: CheckoutSdk,
  attemptId: string,
  raw: unknown,
  now: () => Date = () => new Date(),
): Promise<ConsentRecord | null> {
  const page = await sdk.data.list({ table: 'checkout_attempts', where: { attempt_id: attemptId }, limit: 1 });
  if (page.items[0]) return null;
  return parseConsent(sdk, raw, now);
}
