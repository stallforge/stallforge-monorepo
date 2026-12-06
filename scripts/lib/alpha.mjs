// Checks the invite-only alpha files: the named developer list, the security policy and the issue forms.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MIN_DEVELOPERS = 1;
export const MAX_DEVELOPERS = 10;

const COLUMNS = ['handle', 'alias', 'area', 'invited on'];
const HANDLE = /^@?[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const EMAIL = /[^\s@|]+@[^\s@|]+\.[^\s@|]+/;
const PLACEHOLDER = /\b(?:todo|tbd|example|name here)\b/i;
const FORMS = ['bug_report.yml', 'plugin_feedback.yml', 'docs_problem.yml'];
const TIMELINE_WORDS = [
  { word: 'acknowledge', pattern: 'acknowledg' },
  { word: 'update', pattern: 'update' },
  { word: 'disclosure', pattern: 'disclosure' },
];

/** @param {string} line */
function cellsOf(line) {
  const trimmed = line.trim();
  return trimmed
    .slice(trimmed.startsWith('|') ? 1 : 0, trimmed.endsWith('|') ? -1 : undefined)
    .split('|')
    .map((cell) => cell.trim());
}

/** @param {string[]} cells */
function isSeparator(cells) {
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/** @param {string} handle */
const normalize = (handle) => handle.replace(/^@/, '').toLowerCase();

/**
 * Read the developer table (columns Handle, Alias, Area, Invited on) and return the rows with a handle.
 * @param {string} markdown
 */
export function parseDevelopers(markdown) {
  /** @type {Array<{ handle: string, alias: string, area: string, invitedOn: string, valid: boolean, problem: string }>} */
  const rows = [];
  let inTable = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith('|')) {
      inTable = false;
      continue;
    }
    const cells = cellsOf(line);
    if (!inTable) {
      inTable = cells.map((cell) => cell.toLowerCase()).join('|') === COLUMNS.join('|');
      continue;
    }
    if (isSeparator(cells)) continue;
    const [handle = '', alias = '', area = '', invitedOn = ''] = cells;
    if (handle === '') continue;
    const problems = [];
    if (!HANDLE.test(handle)) problems.push('handle is not a GitHub handle');
    if (cells.some((cell) => EMAIL.test(cell))) problems.push('a cell holds an email address');
    if (cells.some((cell) => PLACEHOLDER.test(cell))) problems.push('a cell holds a placeholder word');
    rows.push({ handle, alias, area, invitedOn, valid: problems.length === 0, problem: problems.join('; ') });
  }
  const seen = new Set();
  /** @type {string[]} */
  const duplicates = [];
  /** @type {typeof rows} */
  const unique = [];
  for (const entry of rows) {
    if (!entry.valid) continue;
    const key = normalize(entry.handle);
    if (seen.has(key)) {
      if (!duplicates.includes(key)) duplicates.push(key);
      continue;
    }
    seen.add(key);
    unique.push(entry);
  }
  return { rows, unique, duplicates };
}

/**
 * @param {string} root
 * @param {string} relative
 */
function read(root, relative) {
  const full = join(root, relative);
  return existsSync(full) ? readFileSync(full, 'utf8') : null;
}

/**
 * @param {string} text
 * @param {string} word
 */
function hasTimelineNumber(text, word) {
  return text.split(/\r?\n/).some((line) => new RegExp(word, 'i').test(line) && /\d+\s*days?\b/i.test(line));
}

/**
 * Return one line per failed condition; an empty list means the alpha is ready to invite developers.
 * @param {{ root: string }} options
 */
export function checkAlpha({ root }) {
  /** @type {string[]} */
  const failures = [];

  const list = read(root, 'ALPHA-DEVELOPERS.md');
  if (list === null) {
    failures.push('ALPHA-DEVELOPERS.md is missing');
  } else {
    const { rows, unique, duplicates } = parseDevelopers(list);
    for (const entry of rows) {
      if (!entry.valid) failures.push(`invalid developers row "${entry.handle}": ${entry.problem}`);
    }
    for (const handle of duplicates) failures.push(`duplicate developers handle: ${handle}`);
    if (unique.length < MIN_DEVELOPERS || unique.length > MAX_DEVELOPERS) {
      failures.push(`${unique.length} of ${MIN_DEVELOPERS} to ${MAX_DEVELOPERS} developers`);
    }
  }

  const security = read(root, 'SECURITY.md');
  if (security === null) {
    failures.push('SECURITY.md is missing');
  } else {
    for (const { word, pattern } of TIMELINE_WORDS) {
      if (!hasTimelineNumber(security, pattern)) {
        failures.push(`SECURITY.md has no number of days next to the word "${word}"`);
      }
    }
  }

  if (read(root, 'ALPHA.md') === null) failures.push('ALPHA.md is missing');

  for (const file of ['config.yml', ...FORMS]) {
    const relative = `.github/ISSUE_TEMPLATE/${file}`;
    const text = read(root, relative);
    if (text === null) {
      failures.push(`${relative} is missing`);
      continue;
    }
    if (file === 'config.yml') continue;
    for (const key of ['name', 'body']) {
      if (!new RegExp(`^${key}:`, 'm').test(text)) failures.push(`${relative} has no top-level ${key}: key`);
    }
  }

  return failures;
}
