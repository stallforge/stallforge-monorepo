// Parse maintainer review records and the reviewers list. Author entry files never set the label.
import path from 'node:path';
import { assertNotSymlink, listJsonFiles, MAX_FILE_BYTES, readBoundedFile } from '../fs-safe.mjs';

const COMMIT = /^[0-9a-f]{40}$/;
const HANDLE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const PLUGIN_NAME = /^[a-z][a-z0-9-]{0,62}$/;
const RECORD_FILE = /^[a-z][a-z0-9-]{0,62}\.json$/;
const MAX_RECORDS = 500;
const MAX_REVIEWERS = 50;
const RECORD_KEYS = new Set(['format', 'name', 'reviews']);
const ROW_KEYS = new Set(['version', 'commit', 'reviewer', 'at']);
const REVIEWERS_KEYS = new Set(['format', 'reviewers']);

/**
 * @param {unknown} value
 * @param {string} pathLabel
 * @param {string[]} errors
 * @returns {value is Record<string, unknown>}
 */
function isObject(value, pathLabel, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${pathLabel}: must be an object`);
    return false;
  }
  return true;
}

/**
 * @param {Record<string, unknown>} object
 * @param {Set<string>} allowed
 * @param {string} pathLabel
 * @param {string[]} errors
 */
function closedKeys(object, allowed, pathLabel, errors) {
  for (const key of Object.keys(object)) {
    if (!allowed.has(key)) {
      errors.push(`${pathLabel}: unknown key ${key}`);
      return;
    }
  }
}

/**
 * @param {Buffer | string | Uint8Array} bytes
 * @param {string} name
 * @returns {{ ok: true, records: { version: string, commit: string, reviewer: string, at: string }[] } | { ok: false, records: [], errors: string[] }}
 */
export function parseReviewRecords(bytes, name) {
  /** @type {string[]} */
  const errors = [];
  if (typeof name !== 'string' || !PLUGIN_NAME.test(name)) {
    return { ok: false, records: [], errors: ['/: name must match the plugin name pattern'] };
  }
  let value;
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return { ok: false, records: [], errors: ['/: not valid JSON'] };
  }
  if (!isObject(value, '/', errors)) return { ok: false, records: [], errors };
  closedKeys(value, RECORD_KEYS, '/', errors);
  if (errors.length > 0) return { ok: false, records: [], errors };

  if (value.format !== 1) errors.push('/format: must be 1');
  if (value.name !== name) errors.push(`/name: must equal ${name}`);
  if (!Array.isArray(value.reviews)) {
    errors.push('/reviews: must be an array');
    return { ok: false, records: [], errors };
  }
  if (value.reviews.length > MAX_RECORDS) {
    errors.push(`/reviews: at most ${MAX_RECORDS} records`);
    return { ok: false, records: [], errors };
  }

  /** @type {{ version: string, commit: string, reviewer: string, at: string }[]} */
  const records = [];
  const seen = new Set();
  for (let i = 0; i < value.reviews.length; i += 1) {
    const row = value.reviews[i];
    const base = `/reviews/${i}`;
    if (!isObject(row, base, errors)) continue;
    closedKeys(row, ROW_KEYS, base, errors);
    if (errors.length > 0) break;
    if (typeof row.version !== 'string' || row.version.length === 0 || row.version.length > 64) {
      errors.push(`${base}/version: must be a non-empty string`);
    }
    if (typeof row.commit !== 'string' || !COMMIT.test(row.commit)) {
      errors.push(`${base}/commit: must be 40 lower-case hex characters`);
    }
    if (typeof row.reviewer !== 'string' || !HANDLE.test(row.reviewer)) {
      errors.push(`${base}/reviewer: must be a GitHub-style handle`);
    }
    if (typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) {
      errors.push(`${base}/at: must be a valid ISO date`);
    }
    if (errors.length > 0) break;
    const key = `${row.version}@${row.commit}`;
    if (seen.has(key)) {
      errors.push(`${base}: duplicate version and commit ${key}`);
      break;
    }
    seen.add(key);
    records.push({
      version: /** @type {string} */ (row.version),
      commit: /** @type {string} */ (row.commit),
      reviewer: /** @type {string} */ (row.reviewer),
      at: /** @type {string} */ (row.at),
    });
  }
  if (errors.length > 0) return { ok: false, records: [], errors };
  return { ok: true, records };
}

/**
 * @param {Buffer | string | Uint8Array} bytes
 * @returns {{ ok: true, reviewers: string[] } | { ok: false, reviewers: [], errors: string[] }}
 */
export function parseReviewers(bytes) {
  /** @type {string[]} */
  const errors = [];
  let value;
  try {
    value = JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return { ok: false, reviewers: [], errors: ['/: not valid JSON'] };
  }
  if (!isObject(value, '/', errors)) return { ok: false, reviewers: [], errors };
  closedKeys(value, REVIEWERS_KEYS, '/', errors);
  if (errors.length > 0) return { ok: false, reviewers: [], errors };
  if (value.format !== 1) errors.push('/format: must be 1');
  if (!Array.isArray(value.reviewers)) {
    errors.push('/reviewers: must be an array');
    return { ok: false, reviewers: [], errors };
  }
  if (value.reviewers.length > MAX_REVIEWERS) {
    errors.push(`/reviewers: at most ${MAX_REVIEWERS} handles`);
    return { ok: false, reviewers: [], errors };
  }
  /** @type {string[]} */
  const reviewers = [];
  const seen = new Set();
  for (let i = 0; i < value.reviewers.length; i += 1) {
    const handle = value.reviewers[i];
    if (typeof handle !== 'string' || !HANDLE.test(handle)) {
      errors.push(`/reviewers/${i}: must be a GitHub-style handle`);
      break;
    }
    if (seen.has(handle)) {
      errors.push(`/reviewers/${i}: duplicate handle ${handle}`);
      break;
    }
    seen.add(handle);
    reviewers.push(handle);
  }
  if (errors.length > 0) return { ok: false, reviewers: [], errors };
  return { ok: true, reviewers };
}

/**
 * @param {string} reviewsDir
 * @returns {Map<string, { version: string, commit: string, reviewer: string, at: string }[]>}
 */
export function loadReviewRecords(reviewsDir) {
  const files = listJsonFiles(reviewsDir, {
    label: 'reviews folder',
    namePattern: RECORD_FILE,
  });
  /** @type {Map<string, { version: string, commit: string, reviewer: string, at: string }[]>} */
  const map = new Map();
  for (const file of files) {
    const base = path.basename(file);
    const name = base.slice(0, -'.json'.length);
    const bytes = readBoundedFile(file, { maxBytes: MAX_FILE_BYTES, label: 'review records' });
    const parsed = parseReviewRecords(bytes, name);
    if (!parsed.ok) {
      throw new Error(`review records ${base}: ${parsed.errors[0]}`);
    }
    map.set(name, parsed.records);
  }
  return map;
}

/**
 * @param {string} reviewersFile
 * @returns {string[]}
 */
export function loadReviewers(reviewersFile) {
  assertNotSymlink(reviewersFile, 'reviewers file');
  const bytes = readBoundedFile(reviewersFile, { maxBytes: MAX_FILE_BYTES, label: 'reviewers file' });
  const parsed = parseReviewers(bytes);
  if (!parsed.ok) {
    throw new Error(`reviewers file: ${parsed.errors[0]}`);
  }
  return parsed.reviewers;
}
