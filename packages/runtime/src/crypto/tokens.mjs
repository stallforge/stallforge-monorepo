// Opaque random tokens (sessions, API key secrets, reset links) are stored only as a tagged SHA-256 hash.
import crypto from 'node:crypto';

export function randomToken(bytes = 32) {
  if (!Number.isInteger(bytes) || bytes < 16 || bytes > 128) throw new RangeError('a token has 16 to 128 random bytes');
  return crypto.randomBytes(bytes).toString('base64url');
}

// The result carries its algorithm: sha256:<hex>.
export function hashToken(token) {
  if (typeof token !== 'string' || token === '') throw new TypeError('a token must be non-empty text');
  return `sha256:${crypto.createHash('sha256').update(token, 'utf8').digest('hex')}`;
}

export function tokenMatches(token, stored) {
  if (typeof token !== 'string' || token === '' || typeof stored !== 'string') return false;
  const left = Buffer.from(hashToken(token));
  const right = Buffer.from(stored);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
