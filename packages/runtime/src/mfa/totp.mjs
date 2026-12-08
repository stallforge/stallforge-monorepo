// Time-based one-time codes (RFC 6238): HMAC-SHA1, 6 digits, 30 second steps.
import crypto from 'node:crypto';

export const STEP_SECONDS = 30;

export function hotp(key, counter, digits = 6) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = mac[mac.length - 1] & 0xf;
  const bin = ((mac[offset] & 0x7f) << 24) | (mac[offset + 1] << 16) | (mac[offset + 2] << 8) | mac[offset + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const stepAt = (ms) => Math.floor(ms / 1000 / STEP_SECONDS);

/** Returns the matching step or null. Compares in constant time across the window. */
export function verifyTotp(key, code, nowMs, { window = 1, lastStep = -1 } = {}) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const expected = Buffer.from(code);
  const center = stepAt(nowMs);
  let matched = null;
  for (let delta = -window; delta <= window; delta += 1) {
    const step = center + delta;
    if (step <= lastStep) continue;
    const candidate = Buffer.from(hotp(key, step));
    if (candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected)) {
      matched = step;
    }
  }
  return matched;
}
