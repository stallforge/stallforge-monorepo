// Single-use recovery codes: shown once, stored only as SHA-256 hashes.
import crypto from 'node:crypto';
import { hashToken } from '../crypto/tokens.mjs';

// Alphabet without look-alike characters (no 0/O, 1/l/I).
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

function randomChunk(length) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export function generateRecoveryCodes(n = 10) {
  if (!Number.isInteger(n) || n < 1 || n > 50) throw new RangeError('recovery code count is out of range');
  const codes = new Set();
  while (codes.size < n) {
    // 10 alphabet characters ≈ 51.6 bits (log2(32)*10).
    codes.add(`${randomChunk(5)}-${randomChunk(5)}`);
  }
  return [...codes];
}

export function normalizeRecoveryCode(code) {
  if (typeof code !== 'string') return '';
  const cleaned = code
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  if (cleaned.length !== 10) return cleaned;
  return `${cleaned.slice(0, 5)}-${cleaned.slice(5)}`;
}

export function hashRecoveryCode(code) {
  return hashToken(normalizeRecoveryCode(code));
}
