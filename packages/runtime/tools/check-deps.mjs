// Fails when the runtime dependency tree holds anything the allow-list does not record. The whole lock file tree is
// checked, transitive packages included; development packages are ignored. Usage: node tools/check-deps.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brand } from '#contracts/brand';

export const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = PKG_ROOT;
export const LOCK_ROOT = path.resolve(PKG_ROOT, '../..');
export const WORKSPACE_KEY = 'packages/runtime';
const REGISTRY = 'https://registry.npmjs.org/';

function packageName(key, entry) {
  const marker = 'node_modules/';
  const at = key.lastIndexOf(marker);
  return at >= 0 ? key.slice(at + marker.length) : (entry.name ?? null);
}

/**
 * Resolve a dependency name from a lock package key the way npm lockfile v3 nests node_modules.
 * @param {Record<string, { name?: string }>} packages
 * @param {string} fromKey
 * @param {string} depName
 */
function resolveDep(packages, fromKey, depName) {
  /** @type {string[]} */
  const candidates = [];
  let cur = fromKey;
  for (;;) {
    candidates.push(cur === '' ? `node_modules/${depName}` : `${cur}/node_modules/${depName}`);
    if (cur === '') break;
    const nested = cur.lastIndexOf('/node_modules/');
    if (nested >= 0) {
      cur = cur.slice(0, nested);
      continue;
    }
    if (cur.startsWith('packages/') || cur.startsWith('plugins/') || cur.startsWith('templates/')) {
      cur = '';
      continue;
    }
    break;
  }
  candidates.push(`node_modules/${depName}`);
  for (const key of candidates) {
    if (packages[key]) return key;
  }
  for (const [key, entry] of Object.entries(packages)) {
    if (!key.includes('node_modules') && entry.name === depName) return key;
  }
  return null;
}

/**
 * @param {{ packages?: Record<string, object> }} lock
 * @param {{ workspaceKey?: string | null }} [options]
 */
export function listRuntimePackages(lock, { workspaceKey = null } = {}) {
  const packages = lock.packages ?? {};
  if (!workspaceKey || !packages[workspaceKey]) {
    const out = [];
    for (const [key, entry] of Object.entries(packages)) {
      if (key === '' || entry.dev === true || entry.devOptional === true) continue;
      out.push({ key, name: packageName(key, entry), version: entry.version ?? null, entry });
    }
    return out;
  }
  const out = [];
  const seen = new Set();
  const queue = [workspaceKey];
  while (queue.length > 0) {
    const key = queue.shift();
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = packages[key];
    if (!entry) continue;
    if (key !== workspaceKey && key !== '') {
      if (entry.dev === true || entry.devOptional === true) continue;
      out.push({ key, name: packageName(key, entry), version: entry.version ?? null, entry });
    }
    for (const depName of Object.keys(entry.dependencies ?? {})) {
      const resolved = resolveDep(packages, key, depName);
      if (resolved) queue.push(resolved);
    }
  }
  return out;
}

export function checkDependencies({ lock, pkg, allowlist, scope = brand.packageScope, workspaceKey = null }) {
  const problems = [];
  const internal = new Set((allowlist.internal ?? []).map((name) => `${scope}/${name}`));
  const allowed = new Map((allowlist.packages ?? []).map((rule) => [rule.name, rule]));
  const seen = new Set();
  for (const item of listRuntimePackages(lock, { workspaceKey })) {
    if (item.name === null) {
      problems.push(`${item.key}: the package name could not be read`);
      continue;
    }
    if (internal.has(item.name)) continue;
    const rule = allowed.get(item.name);
    if (!rule) {
      problems.push(
        `${item.name}${item.version ? `@${item.version}` : ''} (${item.key}) is not in the dependency allow-list`,
      );
      continue;
    }
    seen.add(item.name);
    if (item.version && rule.version !== item.version) {
      problems.push(`${item.name}: the lock file has ${item.version} but the allow-list records ${rule.version}`);
    }
    if (item.entry.hasInstallScript === true && !(allowlist.installScripts ?? []).includes(item.name)) {
      problems.push(`${item.name} runs an install script and is not allowed to`);
    }
    if (typeof item.entry.resolved === 'string' && !item.entry.resolved.startsWith(REGISTRY)) {
      problems.push(`${item.name}: resolved from ${item.entry.resolved}, not from the npm registry`);
    }
    if (item.key.includes('node_modules/') && !item.entry.integrity) {
      problems.push(`${item.name}: the lock file has no integrity hash`);
    }
  }
  for (const section of ['optionalDependencies', 'peerDependencies']) {
    if (Object.keys(pkg[section] ?? {}).length > 0)
      problems.push(`package.json has ${section}; the runtime allows none`);
  }
  for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (internal.has(name)) continue;
    const rule = allowed.get(name);
    if (rule?.direct !== true) {
      problems.push(`${name} is a direct dependency that the allow-list does not record as direct`);
    } else if (rule.declared !== spec) {
      problems.push(`${name}: package.json declares ${spec} but the allow-list records ${rule.declared}`);
    }
  }
  for (const rule of allowlist.packages ?? []) {
    if (rule.direct === true && !(rule.name in (pkg.dependencies ?? {}))) {
      problems.push(`${rule.name} is recorded as direct but package.json does not list it`);
    }
    if (!seen.has(rule.name)) problems.push(`allow-list entry ${rule.name} is not in the dependency tree; remove it`);
  }
  return problems;
}

function main() {
  const readPkg = (file) => JSON.parse(fs.readFileSync(path.join(PKG_ROOT, file), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(LOCK_ROOT, 'package-lock.json'), 'utf8'));
  const allowlist = readPkg('dependency-allowlist.json');
  const problems = checkDependencies({
    lock,
    pkg: readPkg('package.json'),
    allowlist,
    workspaceKey: WORKSPACE_KEY,
  });
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) return 1;
  console.log(`dependency check passed: ${allowlist.packages.length} recorded packages`);
  return 0;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) process.exitCode = main();
