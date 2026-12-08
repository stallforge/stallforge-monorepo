// Fails when the product name appears in a source file outside the brand module, or in a metadata file that is
// not on the allow-list. Usage: node scripts/brand-check.mjs --root <folder>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brandLiterals } from '../packages/contracts/src/brand/index.mjs';
import { isAllowed, listTextFiles, parseRoot, scanLines } from './lib/scan.mjs';

export const BRAND_MODULE = [
  'packages/contracts/src/brand/',
  'packages/admin/src/brand/',
  'templates/storefront-starter/src/brand/',
  'src/brand/',
];

// Paths that may carry the name (package scopes, rules, docs, test labels, workflows).
export const PATH_ALLOWED = [
  ...BRAND_MODULE,
  '.cursor/',
  '.husky/',
  '.github/',
  '.changeset/',
  'docs/',
  'scripts/',
  'infra/',
  'freeze/',
  '.trail/',
];

// Metadata files may carry the name because package names need the scope (basename match at any depth).
export const METADATA_ALLOWED = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'README.md',
  'CHANGELOG.md',
  'repos.json',
  'DCO',
  'CODEOWNERS',
];

// Source files: the name is never allowed in them outside the allowed paths.
export const SOURCE_EXTENSIONS = new Set(['.mjs', '.cjs', '.js', '.ts', '.mts', '.yml', '.yaml', '.sh', '.py']);

/**
 * @param {string} root
 * @param {{ literals?: string[] }} [options]
 */
export function findBrandViolations(root, { literals = brandLiterals() } = {}) {
  if (literals.length === 0) throw new Error('no brand literals to check');
  const escaped = literals.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(escaped.join('|'), 'i');
  const files = listTextFiles(root).filter((file) => !isAllowed(file, PATH_ALLOWED));
  /** @type {Array<{ file: string, line: number, literal: unknown, kind: string }>} */
  const violations = [];
  for (const hit of scanLines(root, files, (text) => pattern.exec(text)?.[0] ?? null)) {
    const kind = SOURCE_EXTENSIONS.has(path.extname(hit.file)) ? 'source' : 'metadata';
    if (kind === 'metadata' && isAllowed(hit.file, METADATA_ALLOWED)) continue;
    violations.push({ file: hit.file, line: hit.line, literal: hit.found, kind });
  }
  return violations;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const violations = findBrandViolations(root);
  for (const item of violations) {
    const why = item.kind === 'source' ? 'source file' : 'metadata file that is not on the allow-list';
    console.error(`brand literal "${item.literal}" in ${item.file}:${item.line} (${why})`);
  }
  if (violations.length > 0) process.exit(1);
  console.log(`brand check passed for ${root}`);
}
