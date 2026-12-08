import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HASHED = /\.[0-9a-f]{6,}(?=\.[^.]+$)/i;
const TEXT = new Set(['.js', '.mjs', '.css', '.html', '.json', '.map']);

/**
 * Runtime immutable caching requires basename name.<hex>.ext (see admin-static cacheControl).
 * Vite/Rolldown hashes can include non-hex characters; rewrite to content sha256 hex.
 */
export function hexName(filePath, contents) {
  const base = path.basename(filePath);
  if (HASHED.test(base)) return base;
  const ext = path.extname(base);
  const stem = base.slice(0, -ext.length);
  const withoutHash = stem.replace(/\.[^.]+$/, '');
  const digest = createHash('sha256').update(contents).digest('hex').slice(0, 8);
  return `${withoutHash}.${digest}${ext}`;
}

function listFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out);
    else out.push(full);
  }
  return out;
}

export function rewriteHashedNames(distDir) {
  const files = listFiles(distDir);
  /** @type {Map<string, string>} */
  const renames = new Map();

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (ext !== '.js' && ext !== '.css') continue;
    const contents = readFileSync(file);
    const next = hexName(file, contents);
    if (next === path.basename(file)) continue;
    const dest = path.join(path.dirname(file), next);
    renameSync(file, dest);
    renames.set(path.basename(file), next);
  }

  if (renames.size === 0) return renames;

  for (const file of listFiles(distDir)) {
    if (!TEXT.has(path.extname(file).toLowerCase())) continue;
    let text = readFileSync(file, 'utf8');
    let changed = false;
    for (const [from, to] of renames) {
      if (text.includes(from)) {
        text = text.split(from).join(to);
        changed = true;
      }
    }
    if (changed) writeFileSync(file, text);
  }

  return renames;
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.resolve(here, '../dist');
  const renames = rewriteHashedNames(distDir);
  if (renames.size > 0) {
    process.stdout.write(`hex-hash-names: rewrote ${renames.size} file(s)\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
