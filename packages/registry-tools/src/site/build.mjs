// Assemble an unsigned registry site: index.json plus content-addressed blobs from prepared entries.
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '#cli/bundle';
import { buildIndex } from '../build-index.mjs';
import { assertNotSymlink, readBoundedFile } from '../fs-safe.mjs';
import { listBundleFiles } from '../gate/files.mjs';
import { makeReviewDecision } from '../review/decide.mjs';
import { findPreviousEntry, reviewNeeded } from '../review/needed.mjs';
import { loadReviewers, loadReviewRecords } from '../review/records.mjs';

export const BUILT_ENTRY_SUFFIX = '.entry.json';

/**
 * Read prepared `.entry.json` files from a prepare-all output folder, skipping bundle directories.
 * @param {string} builtDir
 * @returns {{ file: string, entry: any, bundleDir: string }[]}
 */
export function loadPreparedEntries(builtDir) {
  const root = path.resolve(builtDir);
  assertNotSymlink(root, 'built folder');
  if (!fs.statSync(root).isDirectory()) throw new Error(`built folder ${root} is not a directory`);
  const names = fs.readdirSync(root);
  /** @type {{ file: string, entry: any, bundleDir: string }[]} */
  const rows = [];
  for (const name of names.sort()) {
    const full = path.join(root, name);
    const st = assertNotSymlink(full, 'built folder');
    if (st.isDirectory()) continue;
    if (!st.isFile()) throw new Error(`built folder entry ${name} is not a regular file`);
    if (!name.endsWith(BUILT_ENTRY_SUFFIX)) {
      throw new Error(`built folder file ${name} must end with ${BUILT_ENTRY_SUFFIX}`);
    }
    const raw = readBoundedFile(full, { label: 'entry file' });
    let entry;
    try {
      entry = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new Error(`entry file ${full} is not valid JSON`);
    }
    const folderName = name.slice(0, -BUILT_ENTRY_SUFFIX.length);
    const bundleDir = path.join(root, folderName);
    if (!fs.existsSync(bundleDir) || !fs.statSync(bundleDir).isDirectory()) {
      throw new Error(`built folder is missing bundle directory ${folderName}`);
    }
    assertNotSymlink(bundleDir, 'bundle folder');
    rows.push({ file: full, entry, bundleDir });
  }
  return rows;
}

function assertOutEmpty(outDir) {
  const root = path.resolve(outDir);
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
    return root;
  }
  assertNotSymlink(root, 'out folder');
  if (!fs.statSync(root).isDirectory()) throw new Error(`out folder ${root} is not a directory`);
  const names = fs.readdirSync(root);
  if (names.length > 0) {
    throw new Error(`out folder ${root} is not empty; refuse to overwrite`);
  }
  return root;
}

/**
 * @param {{
 *   builtDir: string,
 *   reviewsDir: string,
 *   reviewersFile: string,
 *   previous?: any,
 *   signingKeyId: string,
 *   outDir: string,
 *   now?: Date,
 *   lifetimeDays?: number,
 * }} input
 */
export function buildSite({
  builtDir,
  reviewsDir,
  reviewersFile,
  previous = null,
  signingKeyId,
  outDir,
  now = new Date(),
  lifetimeDays = 14,
}) {
  if (!builtDir || !reviewsDir || !reviewersFile || !signingKeyId || !outDir) {
    throw Object.assign(new Error('site build needs --built, --reviews, --reviewers, --signing-key-id and --out'), {
      code: 'ERR_USAGE',
    });
  }
  const outRoot = assertOutEmpty(outDir);
  const prepared = loadPreparedEntries(builtDir);
  const records = loadReviewRecords(reviewsDir);
  const reviewers = loadReviewers(reviewersFile);
  const reviewDecision = makeReviewDecision({ records, reviewers, now });
  const reviewPolicy = (entry) =>
    reviewNeeded({
      entry,
      previous: findPreviousEntry(previous, entry.name),
    });

  const blobsDir = path.join(outRoot, 'blobs');
  fs.mkdirSync(blobsDir, { recursive: true });
  /** @type {Set<string>} */
  const written = new Set();

  for (const row of prepared) {
    if (!row.entry?.author?.key_id || !row.entry?.author?.public_key || !row.entry?.author?.signature) {
      throw new Error(`${row.entry?.name ?? 'entry'}@${row.entry?.version ?? '?'} is missing author attestation`);
    }
    const files = listBundleFiles(row.bundleDir).filter((file) => !file.symlink);
    for (const file of files) {
      const bytes = readBoundedFile(path.join(row.bundleDir, file.path), {
        label: 'bundle file',
        maxBytes: 16 * 1024 * 1024,
      });
      const digest = sha256(bytes);
      const listed = row.entry.files?.find((item) => item.path === file.path);
      if (listed && listed.sha256 !== digest) {
        throw new Error(`bundle file ${file.path} hash ${digest} does not match entry ${listed.sha256}`);
      }
      if (written.has(digest)) continue;
      fs.writeFileSync(path.join(blobsDir, digest), bytes, { flag: 'wx' });
      written.add(digest);
    }
  }

  const { bytes, index } = buildIndex({
    entries: prepared.map((row) => row.entry),
    previous,
    now,
    signingKeyId,
    lifetimeDays,
    reviewDecision,
    reviewPolicy,
  });
  const indexPath = path.join(outRoot, 'index.json');
  fs.writeFileSync(indexPath, bytes, { flag: 'wx' });
  return { ok: true, indexPath, index, blobCount: written.size };
}

/**
 * @param {Record<string, string | undefined>} args
 * @param {{ now?: Date }} [opts]
 */
export function siteBuild(args, { now = new Date() } = {}) {
  const built = args.built;
  const reviews = args.reviews;
  const reviewers = args.reviewers;
  const signingKeyId = args['signing-key-id'];
  const out = args.out;
  if (!built || !reviews || !reviewers || !signingKeyId || !out) {
    throw Object.assign(new Error('site build needs --built, --reviews, --reviewers, --signing-key-id and --out'), {
      code: 'ERR_USAGE',
    });
  }
  let previous = null;
  if (args.previous) {
    const raw = fs.readFileSync(path.resolve(args.previous));
    previous = JSON.parse(raw.toString('utf8'));
  }
  const lifetimeDays = args['lifetime-days'] === undefined ? 14 : Number(args['lifetime-days']);
  const result = buildSite({
    builtDir: built,
    reviewsDir: reviews,
    reviewersFile: reviewers,
    previous,
    signingKeyId,
    outDir: out,
    now,
    lifetimeDays,
  });
  return { code: 0, out: `wrote ${result.indexPath} (${result.blobCount} blobs)` };
}
