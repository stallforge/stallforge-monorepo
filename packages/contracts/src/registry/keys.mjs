// Ed25519 helpers for registry signatures. Pure module; no environment reads.
import crypto from 'node:crypto';

const raw = (text) => Buffer.from(String(text).trim(), 'base64');

export function publicKeyFromRaw(base64) {
  const bytes = raw(base64);
  if (bytes.length !== 32) throw new TypeError('an Ed25519 public key is 32 bytes');
  return crypto.createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') },
    format: 'jwk',
  });
}

export function fingerprint(base64) {
  const hex = crypto.createHash('sha256').update(raw(base64)).digest('hex');
  return hex
    .match(/.{1,4}/g)
    .slice(0, 16)
    .join(' ');
}

export const authorMessage = (name, version, bundleSha256) => Buffer.from(`${name}@${version} ${bundleSha256}`, 'utf8');

export function verifyDetached(bytes, signatureBase64, publicKeyBase64) {
  try {
    const signature = raw(signatureBase64);
    return signature.length === 64 && crypto.verify(null, bytes, publicKeyFromRaw(publicKeyBase64), signature);
  } catch {
    return false;
  }
}
