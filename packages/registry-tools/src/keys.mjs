// Offline key generation. Refuses git work trees; never prints private key material.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fingerprint } from '#contracts/src/registry/keys.mjs';

export function insideGitTree(dir) {
  let current = path.resolve(dir);
  for (;;) {
    if (fs.existsSync(path.join(current, '.git'))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

export function generateKeyFiles({ out, id }) {
  const target = path.resolve(out);
  if (insideGitTree(target)) {
    throw new Error('refusing to write a private key inside a git work tree');
  }
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  if (fs.readdirSync(target).length > 0) throw new Error('output folder must be empty');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const jwk = publicKey.export({ format: 'jwk' });
  if (typeof jwk.x !== 'string') throw new TypeError('ed25519 public key is missing');
  const raw = Buffer.from(jwk.x, 'base64url').toString('base64');
  const privatePath = path.join(target, `${id}.private.pem`);
  const publicPath = path.join(target, `${id}.public.txt`);
  fs.writeFileSync(privatePath, pem, { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(publicPath, `${raw}\n`, { flag: 'wx' });
  return {
    publicKey: raw,
    fingerprint: fingerprint(raw),
    privatePath,
    publicPath,
  };
}

export function keysGenerate(args) {
  const out = args.out;
  const id = args.id;
  if (!out || !id) throw new Error('keys generate needs --out and --id');
  const result = generateKeyFiles({ out, id });
  return {
    code: 0,
    out: [`public_key ${result.publicKey}`, `fingerprint ${result.fingerprint}`].join('\n'),
  };
}
