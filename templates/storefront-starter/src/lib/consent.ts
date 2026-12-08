export type Policy = {
  consent_required: boolean;
  policy_version: string;
  terms_url: string;
  privacy_url: string;
  marketing_offered: boolean;
};
export type Consent = { terms: { accepted: true; policy_version: string }; marketing?: true };

export function buildConsent(input: {
  policy: Policy;
  termsChecked: boolean;
  marketingChecked: boolean;
}): Consent | undefined | { error: 'terms_required' } {
  const { policy, termsChecked, marketingChecked } = input;
  if (!policy.consent_required) return undefined;
  if (!termsChecked) return { error: 'terms_required' };
  return {
    terms: { accepted: true, policy_version: policy.policy_version },
    ...(policy.marketing_offered && marketingChecked ? { marketing: true as const } : {}),
  };
}

export function orderingAllowed(input: {
  policy: Policy;
  nodeEnv: string | undefined;
}): { allowed: true } | { allowed: false; reason: 'policy_not_set' } {
  return input.nodeEnv === 'production' && !input.policy.consent_required
    ? { allowed: false, reason: 'policy_not_set' }
    : { allowed: true };
}

/** Defensive read of the policy answer; anything malformed counts as "cannot order". */
export function readPolicy(body: unknown): Policy | null {
  const value = body as Partial<Policy> | null;
  if (value === null || typeof value !== 'object') return null;
  if (typeof value.consent_required !== 'boolean' || typeof value.policy_version !== 'string') return null;
  return {
    consent_required: value.consent_required,
    policy_version: value.policy_version,
    terms_url: typeof value.terms_url === 'string' ? value.terms_url : '',
    privacy_url: typeof value.privacy_url === 'string' ? value.privacy_url : '',
    marketing_offered: value.marketing_offered === true,
  };
}
