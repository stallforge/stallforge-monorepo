// Signs and verifies short-lived tokens with HMAC-SHA256. The key is a separate setting from the master key and has
// no default: without it createSigner refuses.
import crypto from 'node:crypto';

export class SigningError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SigningError';
    this.code = code;
  }
}

const MAX_TTL_SECONDS = 30 * 86400;

// forbidEqualTo is a list of Buffers (the master keys) the signing key must differ from.
export function createSigner({ keyText, forbidEqualTo = [] } = {}) {
  if (typeof keyText !== 'string' || keyText === '') {
    throw new SigningError(
      'signing_key_missing',
      'no signing key is configured; set the signing key setting (there is no default)',
    );
  }
  const key = Buffer.from(keyText, 'base64');
  if (key.length < 32 || key.toString('base64') !== keyText) {
    throw new SigningError('signing_key_invalid', 'the signing key must be at least 32 bytes in standard base64');
  }
  for (const other of forbidEqualTo) {
    if (other.length === key.length && crypto.timingSafeEqual(other, key)) {
      throw new SigningError('signing_key_reuse', 'the signing key must differ from every master key');
    }
  }
  const mac = (text) => crypto.createHmac('sha256', key).update(text).digest();
  return {
    sign(claims, { ttlSeconds = 900, now = () => Date.now() } = {}) {
      if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > MAX_TTL_SECONDS) {
        throw new RangeError('ttlSeconds must be a whole number from 1 to 2592000');
      }
      const issued = Math.floor(now() / 1000);
      const payload = Buffer.from(JSON.stringify({ ...claims, iat: issued, exp: issued + ttlSeconds })).toString(
        'base64url',
      );
      return `v1.${payload}.${mac(`v1.${payload}`).toString('base64url')}`;
    },
    verify(token, { now = () => Date.now() } = {}) {
      if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'malformed' };
      const parts = token.split('.');
      if (parts.length !== 3 || parts[0] !== 'v1') return { ok: false, reason: 'malformed' };
      const expected = mac(`v1.${parts[1]}`);
      const given = Buffer.from(parts[2], 'base64url');
      if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected))
        return { ok: false, reason: 'bad_signature' };
      let claims;
      try {
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      } catch {
        return { ok: false, reason: 'malformed' };
      }
      if (typeof claims.exp !== 'number' || claims.exp * 1000 <= now()) return { ok: false, reason: 'expired' };
      return { ok: true, claims };
    },
  };
}
