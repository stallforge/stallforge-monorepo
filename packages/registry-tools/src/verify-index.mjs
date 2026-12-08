// Verify a published index directory against a root key list.
import fs from 'node:fs';
import path from 'node:path';
import { verifyChain } from '#contracts/src/registry/chain.mjs';

export function verifyIndex({
  dir,
  rootKeysPath,
  lastVersion = 0,
  now = new Date(),
  indexName = 'index.json',
  certName = 'signing-key.json',
}) {
  const root = path.resolve(dir);
  const indexBytes = fs.readFileSync(path.join(root, indexName));
  const indexSig = fs.readFileSync(path.join(root, `${indexName}.sig`), 'utf8').trim();
  const certBytes = fs.readFileSync(path.join(root, certName));
  const certSig = fs.readFileSync(path.join(root, `${certName}.sig`), 'utf8').trim();
  const rootKeys = JSON.parse(fs.readFileSync(path.resolve(rootKeysPath), 'utf8'));
  return verifyChain({
    indexBytes,
    indexSig,
    certBytes,
    certSig,
    rootKeys,
    now,
    lastVersion,
  });
}

export function indexVerify(args, { now = new Date() } = {}) {
  if (!args.dir || !args['root-keys']) {
    throw new Error('index verify needs --dir and --root-keys');
  }
  const lastVersion = args['last-version'] === undefined ? 0 : Number(args['last-version']);
  const result = verifyIndex({
    dir: args.dir,
    rootKeysPath: args['root-keys'],
    lastVersion,
    now,
  });
  if (!result.ok) return { code: 1, out: result.reason };
  return { code: 0, out: 'ok' };
}
