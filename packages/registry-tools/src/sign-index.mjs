// Sign an on-disk index and refuse to succeed unless verifyChain accepts it.
import fs from 'node:fs';
import path from 'node:path';
import { verifyChain } from '#contracts/src/registry/chain.mjs';
import { signDetached } from './sign-bytes.mjs';

export function signIndex({
  indexPath,
  signingKeyPem,
  certPath,
  certSigPath,
  rootKeysPath,
  now = new Date(),
  lastVersion = 0,
}) {
  const indexFile = path.resolve(indexPath);
  const indexBytes = fs.readFileSync(indexFile);
  const certBytes = fs.readFileSync(path.resolve(certPath));
  const certSig = fs.readFileSync(path.resolve(certSigPath), 'utf8').trim();
  const rootKeys = JSON.parse(fs.readFileSync(path.resolve(rootKeysPath), 'utf8'));
  const signature = signDetached(indexBytes, signingKeyPem);
  const sigPath = `${indexFile}.sig`;
  fs.writeFileSync(sigPath, `${signature}\n`);
  const writtenSig = fs.readFileSync(sigPath, 'utf8').trim();
  const result = verifyChain({
    indexBytes: fs.readFileSync(indexFile),
    indexSig: writtenSig,
    certBytes,
    certSig,
    rootKeys,
    now,
    lastVersion,
  });
  if (!result.ok) {
    return { ok: false, reason: result.reason, sigPath, signature: writtenSig };
  }
  return { ok: true, sigPath, signature: writtenSig, result };
}

export function indexSign(args, { now = new Date(), readFile = fs.readFileSync } = {}) {
  const required = ['index', 'signing-key', 'cert', 'cert-sig', 'root-keys'];
  for (const name of required) {
    if (args[name] === undefined) throw new Error(`index sign needs --${name}`);
  }
  const signingKeyPem = readFile(args['signing-key'], 'utf8');
  const signed = signIndex({
    indexPath: args.index,
    signingKeyPem,
    certPath: args.cert,
    certSigPath: args['cert-sig'],
    rootKeysPath: args['root-keys'],
    now,
  });
  if (!signed.ok) {
    return { code: 1, out: signed.reason };
  }
  return { code: 0, out: `wrote ${signed.sigPath}` };
}
