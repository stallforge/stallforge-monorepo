// Policy strings are resource:operation, resource:*, and *:* (the superuser role only). Parts are plain lower-case words.
const PART = /^[a-z][a-z0-9_-]{0,63}$/;
export const SUPERUSER_ROLE = 'superuser';

export function parsePolicy(text) {
  if (typeof text !== 'string' || text.length > 130) return null;
  const at = text.indexOf(':');
  if (at < 1 || text.indexOf(':', at + 1) !== -1) return null;
  const resource = text.slice(0, at);
  const operation = text.slice(at + 1);
  if (resource === '*') return operation === '*' ? { resource, operation, all: true } : null;
  if (!PART.test(resource) || (operation !== '*' && !PART.test(operation))) return null;
  return { resource, operation, all: false };
}

// `needed` must be a concrete permission; `held` may carry a wildcard.
export function policyMatches(held, needed) {
  const have = parsePolicy(held);
  const want = parsePolicy(needed);
  if (have === null || want === null || want.all || want.operation === '*') return false;
  if (have.all) return true;
  return have.resource === want.resource && (have.operation === '*' || have.operation === want.operation);
}

export function scopeKeyOf(tenantId = null, storeId = null) {
  if (storeId !== null) return tenantId !== null ? `tenant:${tenantId}/store:${storeId}` : `store:${storeId}`;
  return tenantId !== null ? `tenant:${tenantId}` : 'platform';
}
