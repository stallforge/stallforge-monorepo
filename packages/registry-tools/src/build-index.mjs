// Build a canonical registry index. Author entry files never decide reviewed.
import fs from 'node:fs';
import path from 'node:path';
import { canonicalIndexBytes, parseIndex } from '#contracts/src/registry/index-format.mjs';
import { readJsonFiles } from './fs-safe.mjs';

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

export function reviewDecisionFromMap(map) {
  return (entry) => {
    const hit = map.get(`${entry.name}@${entry.version}`);
    if (!hit) return { reviewed: false };
    return { reviewed: true, review: hit };
  };
}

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

export function buildIndex({ entries, previous, now, signingKeyId, lifetimeDays = 14, reviewDecision = noReview }) {
  const version = (previous?.version ?? 0) + 1;
  const seen = new Set();
  const plugins = [];
  for (const raw of entries) {
    const entry = stripAuthorReview(raw);
    if (typeof entry.name !== 'string' || typeof entry.version !== 'string') {
      throw new Error('each entry needs name and version');
    }
    const key = `${entry.name}@${entry.version}`;
    if (seen.has(key)) throw new Error(`duplicate plugin ${key}`);
    seen.add(key);
    plugins.push(applyReview(entry, reviewDecision(entry)));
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

export function indexBuild(args, { now = new Date() } = {}) {
  if (!args.entries || !args.out || !args['signing-key-id']) {
    throw new Error('index build needs --entries, --out and --signing-key-id');
  }
  const loaded = readJsonFiles(args.entries, { label: 'entries folder' });
  const entries = loaded.map(({ value }) => value);
  const previous = args.previous ? JSON.parse(fs.readFileSync(path.resolve(args.previous), 'utf8')) : null;
  const reviewMap = loadReviewMap(args.reviews);
  const lifetimeDays = args['lifetime-days'] === undefined ? 14 : Number(args['lifetime-days']);
  const { bytes } = buildIndex({
    entries,
    previous,
    now,
    signingKeyId: args['signing-key-id'],
    lifetimeDays,
    reviewDecision: reviewDecisionFromMap(reviewMap),
  });
  const outDir = path.resolve(args.out);
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'index.json');
  fs.writeFileSync(outPath, bytes, { flag: 'wx' });
  return { code: 0, out: `wrote ${outPath}` };
}
