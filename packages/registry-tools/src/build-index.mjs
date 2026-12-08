// Build a canonical registry index. Author entry files never decide reviewed.
import fs from 'node:fs';
import path from 'node:path';
import { canonicalIndexBytes, parseIndex } from '#contracts/src/registry/index-format.mjs';
import { readJsonFiles } from './fs-safe.mjs';
import { makeReviewDecision } from './review/decide.mjs';
import { findPreviousEntry, formatReasons, reviewNeeded } from './review/needed.mjs';
import { loadReviewers, loadReviewRecords } from './review/records.mjs';

export const noReview = (_entry) => ({ reviewed: false });

function stripAuthorReview(entry) {
  const { reviewed: _reviewed, review: _review, ...rest } = entry;
  return rest;
}

function applyReview(entry, decision) {
  const reviewed = decision?.reviewed === true;
  if (reviewed) {
    if (!decision.review || typeof decision.review !== 'object') {
      throw new Error(`review callback approved ${entry.name}@${entry.version} without a review record`);
    }
    return { ...entry, reviewed: true, review: decision.review };
  }
  const review = decision?.review ?? {
    at: String(entry.published_at ?? '1970-01-01').slice(0, 10),
    commit: entry.source?.commit ?? '0'.repeat(40),
  };
  return { ...entry, reviewed: false, review };
}

/** @deprecated Prefer makeReviewDecision with maintainer records. Kept for library callers. */
export function reviewDecisionFromMap(map) {
  return (entry) => {
    const hit = map.get(`${entry.name}@${entry.version}`);
    if (!hit) return { reviewed: false };
    return { reviewed: true, review: hit };
  };
}

/** @deprecated Prefer loadReviewRecords. Kept for library callers. */
export function loadReviewMap(reviewsDir) {
  const map = new Map();
  if (!reviewsDir) return map;
  for (const { file, value } of readJsonFiles(reviewsDir, { label: 'reviews folder' })) {
    if (!value || typeof value !== 'object') throw new Error(`review file ${file} must be an object`);
    const name = value.name;
    const version = value.version;
    const at = value.at;
    const commit = value.commit;
    if (typeof name !== 'string' || typeof version !== 'string') {
      throw new Error(`review file ${file} needs name and version`);
    }
    if (typeof at !== 'string' || typeof commit !== 'string') {
      throw new Error(`review file ${file} needs at and commit`);
    }
    map.set(`${name}@${version}`, { at, commit });
  }
  return map;
}

/**
 * @typedef {{
 *   name: string,
 *   version: string,
 *   type?: string,
 *   capabilities?: string[],
 *   network_domains?: string[],
 *   payment_origins?: { script?: string[], frame?: string[], connect?: string[] },
 *   dependencies?: { plugin: string, range: string }[],
 *   source?: { commit?: string },
 *   published_at?: string,
 * }} IndexEntryInput
 * @typedef {{ reviewed: boolean, review?: { at: string, commit: string } }} ReviewDecision
 * @typedef {{ version?: number, revoked?: unknown[], plugins?: IndexEntryInput[] }} PreviousIndex
 */

/**
 * @param {{
 *   entries: IndexEntryInput[],
 *   previous: PreviousIndex | null,
 *   now: Date,
 *   signingKeyId: string,
 *   lifetimeDays?: number,
 *   reviewDecision?: (entry: IndexEntryInput) => ReviewDecision,
 *   reviewPolicy?: ((entry: IndexEntryInput) => { required: boolean, reasons: string[] }) | null,
 * }} input
 */
export function buildIndex({
  entries,
  previous,
  now,
  signingKeyId,
  lifetimeDays = 14,
  reviewDecision = noReview,
  reviewPolicy = null,
}) {
  const version = (previous?.version ?? 0) + 1;
  const seen = new Set();
  const plugins = [];
  /** @type {{ name: string, version: string, reasons: string[] }[]} */
  const blocked = [];
  for (const raw of entries) {
    const entry = stripAuthorReview(raw);
    if (typeof entry.name !== 'string' || typeof entry.version !== 'string') {
      throw new Error('each entry needs name and version');
    }
    const key = `${entry.name}@${entry.version}`;
    if (seen.has(key)) throw new Error(`duplicate plugin ${key}`);
    seen.add(key);
    const decision = reviewDecision(entry);
    const applied = applyReview(entry, decision);
    if (reviewPolicy) {
      const needed = reviewPolicy(entry);
      if (needed.required && applied.reviewed !== true) {
        blocked.push({ name: entry.name, version: entry.version, reasons: needed.reasons });
      }
    }
    plugins.push(applied);
  }
  if (blocked.length > 0) {
    const detail = blocked.map((row) => `${row.name}@${row.version} (${formatReasons(row.reasons)})`).join('; ');
    throw Object.assign(new Error(`review_required: ${detail}`), {
      code: 'review_required',
      blocked,
    });
  }
  plugins.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version, 'en', { numeric: true }));
  const index = {
    format: 1,
    version,
    issued_at: now.toISOString(),
    expires_at: new Date(now.getTime() + lifetimeDays * 86_400_000).toISOString(),
    signing_key_id: signingKeyId,
    plugins,
    revoked: previous?.revoked ?? [],
  };
  const bytes = canonicalIndexBytes(index);
  const checked = parseIndex(bytes);
  if (!checked.ok) throw new TypeError(`built index is invalid: ${checked.errors[0]}`);
  return { index: checked.index, bytes };
}

/**
 * @param {Record<string, string | undefined>} args
 * @param {{ now?: Date }} [options]
 */
export function indexBuild(args, { now = new Date() } = {}) {
  if (!args.entries || !args.out || !args['signing-key-id']) {
    throw Object.assign(new Error('index build needs --entries, --out and --signing-key-id'), {
      code: 'ERR_USAGE',
    });
  }
  const hasReviews = args.reviews !== undefined;
  const hasReviewers = args.reviewers !== undefined;
  if (hasReviews !== hasReviewers) {
    throw Object.assign(new Error('index build needs both --reviews and --reviewers, or neither'), {
      code: 'ERR_USAGE',
    });
  }
  const loaded = readJsonFiles(args.entries, { label: 'entries folder' });
  const entries = loaded.map(({ value }) => value);
  const previous = args.previous ? JSON.parse(fs.readFileSync(path.resolve(args.previous), 'utf8')) : null;
  const lifetimeDays = args['lifetime-days'] === undefined ? 14 : Number(args['lifetime-days']);

  /** @type {(entry: IndexEntryInput) => ReviewDecision} */
  let reviewDecision = noReview;
  /** @type {((entry: IndexEntryInput) => { required: boolean, reasons: string[] }) | null} */
  let reviewPolicy = null;
  if (hasReviews && args.reviews && args.reviewers) {
    const records = loadReviewRecords(args.reviews);
    const reviewers = loadReviewers(args.reviewers);
    reviewDecision = makeReviewDecision({ records, reviewers, now });
    reviewPolicy = (entry) =>
      reviewNeeded({
        entry,
        previous: findPreviousEntry(/** @type {PreviousIndex | null} */ (previous), entry.name),
      });
  }

  const { bytes } = buildIndex({
    entries,
    previous,
    now,
    signingKeyId: args['signing-key-id'],
    lifetimeDays,
    reviewDecision,
    reviewPolicy,
  });
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'index.json');
  fs.writeFileSync(outPath, bytes, { flag: 'wx' });
  return { code: 0, out: `wrote ${outPath}` };
}
