// Opaque customer session tokens. The secret is shown once at issue time; only its hash is kept on the record.
// Persistence and sign-in routes are out of scope — callers pass the stored record into verify.
import crypto from 'node:crypto';
import { hashToken, tokenMatches } from '../crypto/tokens.mjs';

export const CUSTOMER_ACTOR_TYPE = 'customer';
export const CUSTOMER_SESSION_COOKIE = 'sf_sid';
export const CUSTOMER_SESSION_DEFAULT_TTL_SECONDS = 2_592_000;

const PREFIX = 'sfc_';
const SAME_SITE = new Set(['Strict', 'Lax', 'None']);

function nowIso(date) {
  return date.toISOString();
}

export function parseCustomerToken(token) {
  if (typeof token !== 'string' || !token.startsWith(PREFIX)) return null;
  const body = token.slice(PREFIX.length);
  const dot = body.indexOf('.');
  if (dot <= 0 || body.indexOf('.', dot + 1) !== -1) return null;
  const id = body.slice(0, dot);
  const secret = body.slice(dot + 1);
  if (id === '' || secret === '') return null;
  return { id, secret };
}

export function createCustomerSessions({ randomBytes = crypto.randomBytes, clock = () => new Date() } = {}) {
  function issue({ customer_id, ttl_seconds }) {
    if (typeof customer_id !== 'string' || customer_id.trim() === '') {
      throw new TypeError('customer_id must be non-empty text');
    }
    if (!Number.isInteger(ttl_seconds) || ttl_seconds < 1) {
      throw new TypeError('ttl_seconds must be a positive integer');
    }
    const id = randomBytes(16).toString('base64url');
    const secret = randomBytes(32).toString('base64url');
    const issuedAt = clock();
    const expiresAt = new Date(issuedAt.getTime() + ttl_seconds * 1000);
    const record = Object.freeze({
      id,
      customer_id: customer_id.trim(),
      secret_hash: hashToken(secret),
      expires_at: nowIso(expiresAt),
      revoked_at: null,
    });
    return { token: `${PREFIX}${id}.${secret}`, record };
  }

  function verify(token, record, now = clock()) {
    if (record === null || typeof record !== 'object') return null;
    const parsed = parseCustomerToken(token);
    if (parsed === null) return null;
    const { id, secret } = parsed;
    if (typeof record.id !== 'string' || id !== record.id) return null;
    if (typeof record.secret_hash !== 'string' || !tokenMatches(secret, record.secret_hash)) return null;
    if (record.revoked_at !== null && record.revoked_at !== undefined) return null;
    if (typeof record.expires_at !== 'string') return null;
    const when = now instanceof Date ? now : new Date(now);
    if (Date.parse(record.expires_at) <= when.getTime()) return null;
    if (typeof record.customer_id !== 'string' || record.customer_id === '') return null;
    return { type: CUSTOMER_ACTOR_TYPE, id: record.customer_id };
  }

  function revoke(record) {
    if (record === null || typeof record !== 'object') throw new TypeError('record must be an object');
    return Object.freeze({
      ...record,
      revoked_at: nowIso(clock()),
    });
  }

  return { issue, verify, revoke };
}

/**
 * Build a Set-Cookie value for a customer session. The token is never written into a log string by this module.
 * @param {{ token: string, sameSite?: 'Strict' | 'Lax' | 'None', secure?: boolean, maxAgeSeconds: number }} input
 */
export function buildSessionCookie({ token, sameSite = 'Lax', secure = true, maxAgeSeconds }) {
  if (typeof token !== 'string' || token.length === 0) throw new TypeError('token must be non-empty text');
  if (!SAME_SITE.has(sameSite)) throw new TypeError('sameSite must be Strict, Lax or None');
  if (secure !== true && secure !== false) throw new TypeError('secure must be a boolean');
  if (sameSite === 'None' && secure !== true) {
    throw new TypeError('SameSite=None requires Secure');
  }
  if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < 0) {
    throw new TypeError('maxAgeSeconds must be a non-negative integer');
  }
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=${token}`,
    'HttpOnly',
    'Path=/',
    `SameSite=${sameSite}`,
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearCookie({ sameSite = 'Lax', secure = true } = {}) {
  if (!SAME_SITE.has(sameSite)) throw new TypeError('sameSite must be Strict, Lax or None');
  if (secure !== true && secure !== false) throw new TypeError('secure must be a boolean');
  if (sameSite === 'None' && secure !== true) {
    throw new TypeError('SameSite=None requires Secure');
  }
  const parts = [`${CUSTOMER_SESSION_COOKIE}=`, 'HttpOnly', 'Path=/', `SameSite=${sameSite}`, 'Max-Age=0'];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}
