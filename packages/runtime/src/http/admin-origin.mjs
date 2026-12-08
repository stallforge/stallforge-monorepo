// Pure rules for credentialed admin CORS and cookie CSRF on cross-origin mutations.
import { normalizeOrigin } from './publishable.mjs';

export const ADMIN_HEADERS = 'Content-Type, Authorization, Idempotency-Key, X-Admin-Request';
export const EXPOSE = 'X-Request-Id, API-Version, Retry-After';
export const ADMIN_METHODS = 'GET, POST, PUT, PATCH, DELETE';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function hasCrLf(value) {
  return typeof value === 'string' && /[\r\n]/.test(value);
}

function listed(origin, allowed) {
  const want = normalizeOrigin(origin);
  if (want === null) return null;
  if (!Array.isArray(allowed) || allowed.length === 0) return null;
  return allowed.some((entry) => normalizeOrigin(entry) === want) ? want : null;
}

function corsHeaders(origin) {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-expose-headers': EXPOSE,
    vary: 'Origin',
  };
}

function preflightHeaders(origin) {
  return {
    ...corsHeaders(origin),
    'access-control-allow-methods': ADMIN_METHODS,
    'access-control-allow-headers': ADMIN_HEADERS,
    'access-control-max-age': '600',
  };
}

/**
 * @param {{
 *   method: string,
 *   origin: string | null | undefined,
 *   requestOrigin: string | null | undefined,
 *   hasAuthorization: boolean,
 *   hasCookie: boolean,
 *   hasAdminHeader: boolean,
 *   allowed: string[],
 * }} input
 * @returns {{ kind: 'pass' | 'preflight' | 'cors' | 'refuse', headers: Record<string, string> }}
 */
export function evaluate({ method, origin, requestOrigin, hasAuthorization, hasCookie, hasAdminHeader, allowed }) {
  if (origin !== undefined && origin !== null && origin !== '' && hasCrLf(origin)) {
    return { kind: 'refuse', headers: {} };
  }

  const raw = typeof origin === 'string' ? origin : '';
  if (raw === '') return { kind: 'pass', headers: {} };

  const matched = listed(raw, allowed);
  const upper = String(method ?? 'GET').toUpperCase();

  if (upper === 'OPTIONS') {
    if (matched === null) return { kind: 'refuse', headers: {} };
    return { kind: 'preflight', headers: preflightHeaders(matched) };
  }

  const own = normalizeOrigin(requestOrigin ?? '');
  const foreign = own === null || normalizeOrigin(raw) !== own;

  if (MUTATING.has(upper) && hasCookie === true && hasAuthorization !== true && foreign) {
    if (matched === null || hasAdminHeader !== true) {
      return { kind: 'refuse', headers: {} };
    }
  }

  if (matched === null) return { kind: 'pass', headers: {} };
  return { kind: 'cors', headers: corsHeaders(matched) };
}
