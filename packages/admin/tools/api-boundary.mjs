import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brand } from '../../contracts/src/brand/index.mjs';

const FORBIDDEN_PACKAGES = [
  `${brand.packageScope}/runtime`,
  `${brand.packageScope}/contracts/src`,
  `${brand.packageScope}/plugin-sdk/src`,
];

const FORBIDDEN_IMPORT = new RegExp(
  String.raw`(?:from|import)\s+['"](node:[^'"]+|${FORBIDDEN_PACKAGES.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')}(?:\/[^'"]*)?)['"]`,
  'g',
);
const RELATIVE_IMPORT = /(?:from|import)\s+['"](\.\.[^'"]+)['"]/g;
const NETWORK = /\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/g;
const ALLOWED_NETWORK = new Set(['src/lib/api.ts', 'src/lib/config.ts', 'src/app.tsx']);

/**
 * @param {string} fromFile
 * @param {string} importPath
 */
function leavesAdmin(fromFile, importPath) {
  if (!importPath.startsWith('.')) return false;
  const fromDir = path.posix.dirname(fromFile);
  const resolved = path.posix.normalize(path.posix.join(fromDir, importPath));
  return resolved === '..' || resolved.startsWith('../') || path.posix.isAbsolute(resolved);
}

/**
 * @param {Record<string, string>} files
 * @returns {string[]}
 */
export function scanAdminBoundary(files) {
  /** @type {string[]} */
  const findings = [];
  for (const [file, source] of Object.entries(files)) {
    const normalized = file.split(path.sep).join('/');
    for (const match of source.matchAll(FORBIDDEN_IMPORT)) {
      findings.push(`${normalized}: forbidden import ${match[1]}`);
    }
    for (const match of source.matchAll(RELATIVE_IMPORT)) {
      if (leavesAdmin(normalized, match[1])) {
        findings.push(`${normalized}: relative path leaves packages/admin (${match[1]})`);
      }
    }
    if (!ALLOWED_NETWORK.has(normalized)) {
      for (const match of source.matchAll(NETWORK)) {
        findings.push(`${normalized}: ${match[1]}( is only allowed in src/lib/api.ts and src/lib/config.ts`);
      }
    }
  }
  return findings;
}

function listSources(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listSources(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

export function scanAdminSrc(adminRoot) {
  const srcRoot = path.join(adminRoot, 'src');
  /** @type {Record<string, string>} */
  const files = {};
  for (const file of listSources(srcRoot)) {
    const relative = path.relative(adminRoot, file).split(path.sep).join('/');
    files[relative] = readFileSync(file, 'utf8');
  }
  return scanAdminBoundary(files);
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const findings = scanAdminSrc(path.resolve(here, '..'));
  if (findings.length > 0) {
    process.stderr.write(`${findings.join('\n')}\n`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
