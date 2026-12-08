// Lists the contract files and writes or checks their entries in public-surface.json.
// Usage: node tools/surface-files.mjs --write|--check [--root <folder>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRoot } from './lib/scan.mjs';
import { readSurface, sha256File, writeSurface } from './lib/surface.mjs';

export const CONTRACT_PATTERNS = [
  'schemas/*.json',
  'openapi/*.json',
  'slots.json',
  'extension-points.json',
  'error-codes.json',
  'event-catalog.json',
  'specs/*.md',
  'slot-shapes/*.json',
  'vectors/money-vectors.json',
  'src/admin/predicate-vectors.json',
  'src/admin/contrast-vectors.json',
  'schemas/admin/*.json',
  'types/*.d.ts',
];

// Changes to these files need a version bump (and before 1.0 a migration note). The rest may change in a minor release.
// The error codes and the event catalog are closed lists: a plugin or a client may rely on every entry staying.
export const STABLE_FILES = new Set([
  'schemas/plugin-manifest.schema.json',
  'schemas/data-api.schema.json',
  'schemas/money.schema.json',
  'vectors/money-vectors.json',
  'error-codes.json',
  'event-catalog.json',
]);

export function listContractFiles(root) {
  const found = new Set();
  for (const pattern of CONTRACT_PATTERNS) {
    if (!pattern.includes('*')) {
      if (fs.existsSync(path.join(root, pattern))) found.add(pattern);
      continue;
    }
    const slash = pattern.lastIndexOf('/');
    const dir = pattern.slice(0, slash);
    const expression = new RegExp(
      `^${pattern
        .slice(slash + 1)
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '[^/]*')}$`,
    );
    const full = path.join(root, dir);
    if (!fs.existsSync(full)) continue;
    for (const name of fs.readdirSync(full)) if (expression.test(name)) found.add(`${dir}/${name}`);
  }
  return [...found].sort();
}

export function fileEntries(root) {
  return listContractFiles(root).map((rel) => ({
    id: `file:${rel}`,
    kind: 'contract-file',
    path: rel,
    signature_hash: sha256File(path.join(root, rel)),
    stability: STABLE_FILES.has(rel) ? 'stable' : 'experimental',
  }));
}

// Returns a list of problems: a file that is not listed, has another hash, or is listed but missing.
export function checkFileEntries(root, surface) {
  const problems = [];
  const listed = new Map(
    surface.entries.filter((entry) => entry.kind === 'contract-file').map((entry) => [entry.path, entry]),
  );
  const current = listContractFiles(root);
  for (const rel of current) {
    const entry = listed.get(rel);
    if (!entry) problems.push(`${rel}: not listed in public-surface.json`);
    else if (entry.signature_hash !== sha256File(path.join(root, rel)))
      problems.push(`${rel}: listed hash is out of date`);
  }
  for (const rel of listed.keys()) if (!current.includes(rel)) problems.push(`${rel}: listed but the file is missing`);
  return problems;
}

export function writeFileEntries(root) {
  const file = path.join(root, 'public-surface.json');
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const existing = fs.existsSync(file) ? readSurface(file) : { format: 1, entries: [] };
  const kept = existing.entries.filter((entry) => entry.kind !== 'contract-file');
  writeSurface(file, { ...existing, format: 1, version, entries: [...kept, ...fileEntries(root)] });
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  if (process.argv.includes('--write')) {
    writeFileEntries(root);
    console.log('public-surface.json contract entries written');
  } else {
    const problems = checkFileEntries(root, readSurface(path.join(root, 'public-surface.json')));
    for (const problem of problems) console.error(problem);
    if (problems.length > 0) process.exit(1);
    console.log('every contract file is listed in public-surface.json with its current hash');
  }
}
