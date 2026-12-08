// Certify a short-lived CI signing key with an offline root private key.
import fs from 'node:fs';
import path from 'node:path';
import { parseCertificate } from '#contracts/src/registry/index-format.mjs';
import { signDetached } from './sign-bytes.mjs';

function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = sortValue(value[key]);
    return out;
  }
  return value;
}

export function canonicalCertificateBytes(cert) {
  return Buffer.from(`${JSON.stringify(sortValue(cert), null, 2)}\n`, 'utf8');
}

export function certifySigningKey({ rootKeyPem, rootId, signingPublic, keyId, days, out, now = new Date() }) {
  const lifetime = Number(days);
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > 100) {
    throw new Error('days must be an integer from 1 to 100');
  }
  const publicKey = String(signingPublic).trim();
  let raw;
  try {
    raw = Buffer.from(publicKey, 'base64');
  } catch {
    throw new Error('signing public key is not valid base64');
  }
  if (raw.length !== 32) {
    throw new Error('signing public key must be 32 raw bytes');
  }
  const notBefore = now.toISOString();
  const expiresAt = new Date(now.getTime() + lifetime * 86_400_000).toISOString();
  const cert = {
    format: 1,
    key_id: keyId,
    public_key: publicKey,
    root_key_id: rootId,
    not_before: notBefore,
    expires_at: expiresAt,
  };
  const bytes = canonicalCertificateBytes(cert);
  const checked = parseCertificate(bytes);
  if (!checked.ok) throw new TypeError(`built certificate is invalid: ${checked.errors[0]}`);
  const signature = signDetached(bytes, rootKeyPem);
  const target = path.resolve(out);
  fs.mkdirSync(target, { recursive: true });
  const certPath = path.join(target, 'signing-key.json');
  const sigPath = path.join(target, 'signing-key.json.sig');
  fs.writeFileSync(certPath, bytes, { flag: 'wx' });
  fs.writeFileSync(sigPath, `${signature}\n`, { flag: 'wx' });
  return { cert, bytes, signature, certPath, sigPath };
}

export function keysCertify(args, { now = new Date(), readFile = fs.readFileSync } = {}) {
  const required = ['root-key', 'root-id', 'signing-public', 'key-id', 'days', 'out'];
  for (const name of required) {
    if (args[name] === undefined) throw new Error(`keys certify needs --${name}`);
  }
  const rootKeyPem = readFile(args['root-key'], 'utf8');
  const signingPublic = readFile(args['signing-public'], 'utf8').trim();
  const result = certifySigningKey({
    rootKeyPem,
    rootId: args['root-id'],
    signingPublic,
    keyId: args['key-id'],
    days: Number(args.days),
    out: args.out,
    now,
  });
  return { code: 0, out: `wrote ${result.certPath}` };
}
