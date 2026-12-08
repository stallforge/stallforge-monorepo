// Detached Ed25519 signatures over exact byte buffers.
import crypto from 'node:crypto';

export function signDetached(bytes, privateKeyPem) {
  const key = crypto.createPrivateKey(privateKeyPem);
  return crypto.sign(null, Buffer.from(bytes), key).toString('base64');
}

export function privateKeyFromPem(pem) {
  return crypto.createPrivateKey(pem);
}

export function publicRawBase64FromPrivatePem(pem) {
  const privateKey = crypto.createPrivateKey(pem);
  const publicKey = crypto.createPublicKey(privateKey);
  const jwk = publicKey.export({ format: 'jwk' });
  if (typeof jwk.x !== 'string') throw new TypeError('ed25519 public key is missing');
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}
