// Scan admin source for missing English keys and hard-coded user-facing strings.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY_CALL = /\bt\(\s*(['"`])([^'"`]*?)\1|\b(?:labelKey|titleKey|descriptionKey)\s*[:=]\s*(['"`])([^'"`]*?)\3/g;
const DYNAMIC_MARKER = /i18n-dynamic:\s*([a-z][a-z0-9_.]*)/;
const ATTR =
  /(?<![.\w])(?:aria-label|title|placeholder|alt|label|description)\s*=\s*(?:\{\s*)?(['"`])([^'"`]*?[A-Za-z][^'"`]*?)\1/g;
// Do not treat TypeScript `=> Generic<…>` as JSX text (`=` before `>`).
const JSX_TEXT = /(?<!=)>([^<>{}\n]*[A-Za-z][^<>{}\n]*)</g;

const blank = (text) => text.replace(/[^\n]/g, ' ');

function stripComments(text) {
  let code = text.replace(/\/\*[\s\S]*?\*\//g, blank);
  code = code.replace(/(^|[^:])(\/\/.*)$/gm, (_all, lead, comment) => lead + blank(comment));
  return code;
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** Find static t()/labelKey usages and dynamic-key warnings. */
export function scanKeys(source) {
  const used = new Set();
  const warnings = [];
  const code = stripComments(source);
  for (const match of code.matchAll(/\bt\(\s*([A-Za-z_$][\w$]*)\s*([,)])/g)) {
    // Skip TypeScript parameter lists such as `t(key: string, …)`.
    const afterName = code.slice((match.index ?? 0) + match[0].length - 1);
    if (afterName.startsWith(':')) continue;
    const line = lineOf(code, match.index ?? 0);
    const lineText = source.split('\n')[line - 1] ?? '';
    // Also skip when the identifier is immediately typed in the same call site text.
    if (/\bt\(\s*[A-Za-z_$][\w$]*\s*:/.test(lineText)) continue;
    const marker = DYNAMIC_MARKER.exec(lineText);
    if (marker) {
      warnings.push({ line, kind: 'dynamic', prefix: marker[1], allowed: true });
    } else {
      warnings.push({ line, kind: 'dynamic', prefix: null, allowed: false });
    }
  }
  for (const match of source.matchAll(KEY_CALL)) {
    const key = match[2] ?? match[4];
    if (typeof key === 'string' && key !== '') used.add(key);
  }
  return { used: [...used].sort(), warnings };
}

/**
 * @param {{ used: string[], english: Record<string, string>, copyMapKeys: Set<string> }} input
 */
export function checkKeys({ used, english, copyMapKeys }) {
  const failures = [];
  const unused = [];
  for (const key of used) {
    if (!Object.hasOwn(english, key)) failures.push({ kind: 'missing_english', key });
  }
  for (const key of Object.keys(english)) {
    if (key.startsWith('ui.')) continue;
    if (!copyMapKeys.has(key)) failures.push({ kind: 'unmapped_english', key });
    if (!used.includes(key)) unused.push(key);
  }
  return { failures, unused };
}

/**
 * @param {string} tsxSource
 * @param {{ allow?: Array<{ file?: string, text?: string, reason: string }>, file?: string }} [options]
 */
export function scanHardcoded(tsxSource, options = {}) {
  const allow = options.allow ?? [];
  const file = options.file ?? '';
  if (file.includes(`${path.sep}kit${path.sep}`) || file.includes('/kit/')) return [];
  const findings = [];
  const code = stripComments(tsxSource);
  const consider = (text, line, kind) => {
    if (!/[A-Za-z]/.test(text)) return;
    const trimmed = text.trim();
    if (trimmed === '') return;
    const allowed = allow.some(
      (entry) =>
        typeof entry.reason === 'string' &&
        entry.reason.trim() !== '' &&
        ((entry.file && file.endsWith(entry.file)) || (entry.text && entry.text === trimmed)),
    );
    if (!allowed) findings.push({ file, line, kind, text: trimmed });
  };
  for (const match of code.matchAll(JSX_TEXT)) {
    consider(match[1], lineOf(code, match.index ?? 0), 'jsx_text');
  }
  for (const match of code.matchAll(ATTR)) {
    consider(match[2], lineOf(code, match.index ?? 0), 'attr');
  }
  return findings;
}

function loadEnglish(localesDir) {
  const enDir = path.join(localesDir, 'en');
  /** @type {Record<string, string>} */
  const english = {};
  for (const name of fs.readdirSync(enDir).filter((entry) => entry.endsWith('.json'))) {
    Object.assign(english, JSON.parse(fs.readFileSync(path.join(enDir, name), 'utf8')));
  }
  return english;
}

function loadCopyMapKeys(localesDir) {
  const mapDir = path.join(localesDir, 'copy-map');
  const keys = new Set();
  if (!fs.existsSync(mapDir)) return keys;
  for (const name of fs.readdirSync(mapDir).filter((entry) => entry.endsWith('.json'))) {
    const data = JSON.parse(fs.readFileSync(path.join(mapDir, name), 'utf8'));
    const map = data.map ?? data;
    for (const target of Object.values(map)) {
      for (const key of Array.isArray(target) ? target : [target]) keys.add(key);
    }
  }
  return keys;
}

function loadAllow(localesDir) {
  const file = path.join(localesDir, 'hardcoded-allow.json');
  if (!fs.existsSync(file)) return [];
  const list = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(list)) throw new Error('hardcoded-allow.json must be an array');
  for (const entry of list) {
    if (!entry || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      throw new Error('each hardcoded-allow entry needs a non-empty reason');
    }
  }
  return list;
}

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (/\.(tsx|ts|jsx|js)$/.test(entry.name)) yield full;
  }
}

export function checkTree({ srcDir, localesDir }) {
  const english = loadEnglish(localesDir);
  const copyMapKeys = loadCopyMapKeys(localesDir);
  const allow = loadAllow(localesDir);
  if (allow.length > 3) throw new Error('hardcoded-allow.json may list at most 3 entries');
  const used = new Set();
  const warnings = [];
  const hardcoded = [];
  for (const file of walk(srcDir)) {
    const text = fs.readFileSync(file, 'utf8');
    const keys = scanKeys(text);
    for (const key of keys.used) used.add(key);
    for (const warning of keys.warnings) {
      if (!warning.allowed) warnings.push({ file, ...warning });
      else if (warning.prefix && ![...Object.keys(english)].some((key) => key.startsWith(warning.prefix))) {
        warnings.push({ file, ...warning, allowed: false, reason: 'prefix_missing' });
      }
    }
    if (file.endsWith('.tsx') || file.endsWith('.jsx')) {
      hardcoded.push(...scanHardcoded(text, { allow, file }));
    }
  }
  const keyCheck = checkKeys({ used: [...used], english, copyMapKeys });
  return { english, used: [...used], warnings, hardcoded, ...keyCheck };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const srcDir = path.join(root, 'src');
  const localesDir = path.join(root, 'locales');
  try {
    const result = checkTree({ srcDir, localesDir });
    let failed = false;
    for (const item of result.failures) {
      failed = true;
      process.stderr.write(`${item.kind}: ${item.key}\n`);
    }
    for (const item of result.warnings.filter((w) => !w.allowed)) {
      failed = true;
      process.stderr.write(`${item.file}:${item.line} dynamic t() key without i18n-dynamic marker\n`);
    }
    for (const item of result.hardcoded) {
      failed = true;
      process.stderr.write(`${item.file}:${item.line} hard-coded ${item.kind}: ${item.text}\n`);
    }
    for (const key of result.unused) {
      process.stderr.write(`unused english key (info): ${key}\n`);
    }
    process.exitCode = failed ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
