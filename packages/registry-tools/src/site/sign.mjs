// Sign a built site folder and refuse success unless the chain and every blob hash verify.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseIndex } from '#contracts/src/registry/index-format.mjs';
import { assertNotSymlink } from '../fs-safe.mjs';
import { signIndex } from '../sign-index.mjs';
import { verifyIndex } from '../verify-index.mjs';

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/**
 * Verify every file listed in the index exists under blobs/ with the right hash and length,
 * and that blobs/ holds no file the index does not list.
 * @param {string} siteDir
 * @param {Buffer} indexBytes
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifySiteBlobs(siteDir, indexBytes) {
  const root = path.resolve(siteDir);
  const blobsDir = path.join(root, 'blobs');
  if (!fs.existsSync(blobsDir) || !fs.statSync(blobsDir).isDirectory()) {
    return { ok: false, reason: 'blobs folder is missing' };
  }
  assertNotSymlink(blobsDir, 'blobs folder');
  const parsed = parseIndex(indexBytes);
  if (!parsed.ok) {
    return { ok: false, reason: `index invalid: ${parsed.errors[0] ?? 'unknown'}` };
  }
  const index =
    /** @type {{ plugins: Array<{ name: string, version: string, files?: Array<{ sha256: string, bytes: number }> }> }} */ (
      parsed.index
    );
  /** @type {Set<string>} */
  const listed = new Set();
  for (const plugin of index.plugins) {
    for (const file of plugin.files ?? []) {
      listed.add(file.sha256);
      const blobPath = path.join(blobsDir, file.sha256);
      if (!fs.existsSync(blobPath)) {
        return { ok: false, reason: `missing blob ${file.sha256} for ${plugin.name}@${plugin.version}` };
      }
      assertNotSymlink(blobPath, 'blob');
      const bytes = fs.readFileSync(blobPath);
      if (bytes.length !== file.bytes) {
        return {
          ok: false,
          reason: `blob ${file.sha256} length mismatch: got ${bytes.length}, expected ${file.bytes}`,
        };
      }
      const digest = sha256Hex(bytes);
      if (digest !== file.sha256) {
        return { ok: false, reason: `blob ${file.sha256} hash mismatch: got ${digest}` };
      }
    }
  }
  for (const name of fs.readdirSync(blobsDir)) {
    const full = path.join(blobsDir, name);
    const st = assertNotSymlink(full, 'blob');
    if (!st.isFile()) return { ok: false, reason: `unexpected non-file under blobs: ${name}` };
    if (!listed.has(name)) {
      return { ok: false, reason: `extra blob not listed in the index: ${name}` };
    }
  }
  return { ok: true };
}

/**
 * @param {{
 *   siteDir: string,
 *   signingKeyPem: string,
 *   certPath: string,
 *   certSigPath: string,
 *   rootKeysPath: string,
 *   now?: Date,
 *   lastVersion?: number,
 * }} input
 */
export function signSite({
  siteDir,
  signingKeyPem,
  certPath,
  certSigPath,
  rootKeysPath,
  now = new Date(),
  lastVersion = 0,
}) {
  const root = path.resolve(siteDir);
  assertNotSymlink(root, 'site folder');
  const indexPath = path.join(root, 'index.json');
  if (!fs.existsSync(indexPath)) {
    return { ok: false, reason: 'site folder is missing index.json' };
  }

  const signed = signIndex({
    indexPath,
    signingKeyPem,
    certPath,
    certSigPath,
    rootKeysPath,
    now,
    lastVersion,
  });
  if (!signed.ok) {
    return { ok: false, reason: signed.reason ?? 'sign failed' };
  }

  fs.copyFileSync(path.resolve(certPath), path.join(root, 'signing-key.json'));
  fs.copyFileSync(path.resolve(certSigPath), path.join(root, 'signing-key.json.sig'));

  const chain = verifyIndex({
    dir: root,
    rootKeysPath,
    lastVersion,
    now,
  });
  if (!chain.ok) {
    return { ok: false, reason: chain.reason ?? 'chain verify failed' };
  }

  const blobs = verifySiteBlobs(root, fs.readFileSync(indexPath));
  if (!blobs.ok) return blobs;

  return { ok: true, sigPath: signed.sigPath };
}

/**
 * @param {Record<string, string | undefined>} args
 * @param {{ now?: Date, readFile?: typeof fs.readFileSync }} [opts]
 */
export function siteSign(args, { now = new Date(), readFile = fs.readFileSync } = {}) {
  const site = args.site;
  const signingKeyPath = args['signing-key'];
  const cert = args.cert;
  const certSig = args['cert-sig'];
  const rootKeys = args['root-keys'];
  if (!site || !signingKeyPath || !cert || !certSig || !rootKeys) {
    throw Object.assign(new Error('site sign needs --site, --signing-key, --cert, --cert-sig and --root-keys'), {
      code: 'ERR_USAGE',
    });
  }
  const signingKeyPem = String(readFile(signingKeyPath, 'utf8'));
  const signed = signSite({
    siteDir: site,
    signingKeyPem,
    certPath: cert,
    certSigPath: certSig,
    rootKeysPath: rootKeys,
    now,
  });
  if (!signed.ok) return { code: 1, out: signed.reason ?? 'sign failed' };
  return { code: 0, out: `signed ${signed.sigPath}` };
}
