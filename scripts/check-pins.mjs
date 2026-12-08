// Fails when Biome's pin and schema disagree, or when any workspace dependency is not an exact version.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EXACT = /^\d+\.\d+\.\d+$/;
const ALIAS = /^(workspace:|file:|npm:)/;
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'];

/**
 * @param {Record<string, unknown>} pkg
 * @param {string} label
 * @returns {string[]}
 */
export function findUnpinned(pkg, label) {
  /** @type {string[]} */
  const problems = [];
  for (const section of SECTIONS) {
    const block = pkg[section];
    if (block === null || typeof block !== 'object') continue;
    for (const [name, range] of Object.entries(block)) {
      if (typeof range !== 'string') {
        problems.push(`${label}: ${name} is not an exact version: ${String(range)}`);
        continue;
      }
      if (ALIAS.test(range) || EXACT.test(range)) continue;
      problems.push(`${label}: ${name} is not an exact version: ${range}`);
    }
  }
  return problems;
}

/**
 * @param {string} root
 * @returns {{ label: string, pkg: Record<string, unknown> }[]}
 */
export function listWorkspaceManifests(root) {
  const rootPkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  /** @type {{ label: string, pkg: Record<string, unknown> }[]} */
  const manifests = [{ label: 'package.json', pkg: rootPkg }];
  const workspaces = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : [];

  for (const pattern of workspaces) {
    if (typeof pattern !== 'string') continue;
    if (pattern.endsWith('/*')) {
      const dir = path.join(root, pattern.slice(0, -2));
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const manifestPath = path.join(dir, name, 'package.json');
        if (!existsSync(manifestPath)) continue;
        const relative = path.relative(root, manifestPath).split(path.sep).join('/');
        manifests.push({
          label: relative,
          pkg: JSON.parse(readFileSync(manifestPath, 'utf8')),
        });
      }
      continue;
    }
    const manifestPath = path.join(root, pattern, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const relative = path.relative(root, manifestPath).split(path.sep).join('/');
    manifests.push({
      label: relative,
      pkg: JSON.parse(readFileSync(manifestPath, 'utf8')),
    });
  }

  return manifests;
}

function checkBiomePins(root) {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const pinned = pkg.devDependencies?.['@biomejs/biome'];
  const installed = JSON.parse(
    readFileSync(path.join(root, 'node_modules/@biomejs/biome/package.json'), 'utf8'),
  ).version;
  const schema = /schemas\/([0-9.]+)\/schema\.json/.exec(readFileSync(path.join(root, 'biome.json'), 'utf8'))?.[1];
  return [installed, schema]
    .filter((version) => version !== pinned)
    .map((version) => `Biome version ${version} differs from the pin ${pinned}`);
}

export function main(root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')) {
  /** @type {string[]} */
  const problems = [...checkBiomePins(root)];
  for (const { label, pkg } of listWorkspaceManifests(root)) {
    problems.push(...findUnpinned(pkg, label));
  }
  if (problems.length > 0) {
    process.stderr.write(`${problems.join('\n')}\n`);
    process.exitCode = 1;
    return problems;
  }
  return [];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
