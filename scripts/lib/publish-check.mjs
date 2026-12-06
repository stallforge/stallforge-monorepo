// Checks publishable workspace packages offline against tarball and metadata rules.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_TARBALL_FILE_BYTES = 2 * 1024 * 1024;

const EXACT_SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const GITHUB_REPO_URL = /^git\+https:\/\/github\.com\/[^/\s]+\/[^/\s]+\.git$/;
const FORBIDDEN_DIRS = new Set(['test', 'tests', 'fixtures']);

/** @param {string} raw */
function normalizeRelPath(raw) {
  return raw
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

/**
 * @param {unknown} value
 * @param {string[]} [out]
 * @returns {string[]}
 */
function collectExportTargets(value, out = []) {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectExportTargets(item, out);
  } else if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) collectExportTargets(nested, out);
  }
  return out;
}

/** @param {string} pattern */
function wildcardToRegExp(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

/** @param {string} pattern */
function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*');
  return new RegExp(`^${escaped}$`);
}

/**
 * @param {string} pkgDir
 * @returns {{ files: Set<string>, dirs: Set<string> }}
 */
export function collectDiskEntries(pkgDir) {
  /** @type {Set<string>} */
  const files = new Set();
  /** @type {Set<string>} */
  const dirs = new Set();

  /** @param {string} current */
  function walk(current) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      const rel = path.relative(pkgDir, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        dirs.add(rel);
        walk(full);
      } else if (entry.isFile()) {
        files.add(rel);
      }
    }
  }

  walk(pkgDir);
  return { files, dirs };
}

/**
 * @param {string} stdout
 * @param {string} [packageName]
 * @returns {Array<{ path: string, size: number }>}
 */
export function parsePackJson(stdout, packageName) {
  const parsed = JSON.parse(stdout);
  let entry;
  if (Array.isArray(parsed)) {
    entry = (packageName ? parsed.find((item) => item?.name === packageName) : undefined) ?? parsed[0];
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.files)) {
      entry = parsed;
    } else {
      entry = (packageName ? parsed[packageName] : undefined) ?? Object.values(parsed)[0];
    }
  }
  if (!entry || !Array.isArray(entry.files)) {
    throw new Error(`unexpected npm pack --json output for ${packageName ?? 'package'}`);
  }
  return entry.files.map((file) => ({
    path: normalizeRelPath(String(file.path ?? '')),
    size: typeof file.size === 'number' ? file.size : 0,
  }));
}

/**
 * @param {Record<string, unknown>} pkg
 * @returns {Array<{ field: string, raw: string }>}
 */
function collectDeclaredTargets(pkg) {
  /** @type {Array<{ field: string, raw: string }>} */
  const targets = [];
  for (const raw of collectExportTargets(pkg.exports)) {
    targets.push({ field: 'exports', raw });
  }
  if (typeof pkg.main === 'string') targets.push({ field: 'main', raw: pkg.main });
  if (typeof pkg.types === 'string') targets.push({ field: 'types', raw: pkg.types });
  if (typeof pkg.typings === 'string') targets.push({ field: 'typings', raw: pkg.typings });
  if (typeof pkg.bin === 'string') {
    targets.push({ field: 'bin', raw: pkg.bin });
  } else if (pkg.bin && typeof pkg.bin === 'object') {
    for (const [cmd, raw] of Object.entries(pkg.bin)) {
      if (typeof raw === 'string') targets.push({ field: `bin.${cmd}`, raw });
    }
  }
  return targets;
}

/**
 * @param {string} dirPrefix
 * @param {unknown} filesField
 */
function isListedInFiles(dirPrefix, filesField) {
  if (!Array.isArray(filesField)) return false;
  return filesField.some((entry) => {
    if (typeof entry !== 'string') return false;
    const trimmed = entry.trim();
    if (!trimmed || trimmed.startsWith('!')) return false;
    const clean = normalizeRelPath(trimmed)
      .replace(/\/\*\*?$/, '')
      .replace(/\/+$/, '');
    if (!clean) return false;
    if (clean === dirPrefix || clean.startsWith(`${dirPrefix}/`)) return true;
    return dirPrefix.startsWith(`${clean}/`) && /(?:^|\/)(?:tests?|fixtures)(?:$|\/)/.test(clean);
  });
}

/**
 * @param {{
 *   pkg: Record<string, unknown>,
 *   relativeDir?: string,
 *   tarballFiles: Array<{ path: string, size: number }>,
 *   diskFiles?: Set<string>,
 *   diskDirs?: Set<string>,
 *   publicMode?: boolean,
 * }} options
 * @returns {string[]}
 */
export function checkPackagePublish({ pkg, relativeDir, tarballFiles, diskFiles, diskDirs, publicMode = false }) {
  /** @type {string[]} */
  const failures = [];
  const pkgName = typeof pkg.name === 'string' && pkg.name ? pkg.name : (relativeDir ?? '(unknown package)');
  const label = relativeDir ? `${pkgName} (${relativeDir})` : pkgName;

  const normalizedFiles = tarballFiles.map((file) => ({
    path: normalizeRelPath(file.path),
    size: typeof file.size === 'number' ? file.size : 0,
  }));
  const tarballPaths = new Set(normalizedFiles.map((file) => file.path));

  for (const { field, raw } of collectDeclaredTargets(pkg)) {
    const clean = normalizeRelPath(raw).replace(/\/+$/, '');
    if (!clean) continue;
    if (clean.includes('*')) {
      const re = wildcardToRegExp(clean);
      const matchedDisk = diskFiles ? [...diskFiles].filter((file) => re.test(file)) : [];
      for (const diskFile of matchedDisk) {
        if (!tarballPaths.has(diskFile)) {
          failures.push(
            `${label}: declared ${field} "${raw}" matches "${diskFile}", which is missing from the tarball`,
          );
        }
      }
      if (matchedDisk.length === 0 && !normalizedFiles.some((file) => re.test(file.path))) {
        failures.push(`${label}: declared ${field} "${raw}" matches no file in the tarball`);
      }
    } else if (diskDirs?.has(clean)) {
      if (!normalizedFiles.some((file) => file.path.startsWith(`${clean}/`))) {
        failures.push(`${label}: declared ${field} "${raw}" folder is missing from the tarball`);
      }
    } else if (!tarballPaths.has(clean)) {
      failures.push(`${label}: declared ${field} "${raw}" (${clean}) is missing from the tarball`);
    }
  }

  if (Array.isArray(pkg.files)) {
    for (const rawEntry of pkg.files) {
      if (typeof rawEntry !== 'string') continue;
      const trimmed = rawEntry.trim();
      if (!trimmed || trimmed.startsWith('!')) continue;
      const clean = normalizeRelPath(trimmed).replace(/\/+$/, '');
      if (!clean || clean === '.' || clean === '*') continue;
      if (clean.includes('*')) {
        const re = globToRegExp(clean);
        const matchedDisk = diskFiles ? [...diskFiles].filter((file) => re.test(file)) : [];
        if (matchedDisk.length > 0 && !normalizedFiles.some((file) => re.test(file.path))) {
          failures.push(`${label}: declared files entry "${rawEntry}" is missing from the tarball`);
        }
      } else if (diskFiles || diskDirs) {
        if (diskFiles?.has(clean) && !tarballPaths.has(clean)) {
          failures.push(`${label}: declared files entry "${rawEntry}" (${clean}) is missing from the tarball`);
        } else if (diskDirs?.has(clean) && !normalizedFiles.some((file) => file.path.startsWith(`${clean}/`))) {
          failures.push(`${label}: declared files entry "${rawEntry}" (${clean}/) is missing from the tarball`);
        }
      } else if (!tarballPaths.has(clean) && !normalizedFiles.some((file) => file.path.startsWith(`${clean}/`))) {
        failures.push(`${label}: declared files entry "${rawEntry}" (${clean}) is missing from the tarball`);
      }
    }
  }

  if (!tarballPaths.has('README.md')) {
    failures.push(`${label}: tarball is missing README.md`);
  }

  const hasLicenseField = typeof pkg.license === 'string' && pkg.license.trim().length > 0;
  const hasLicenseFile = normalizedFiles.some((file) => /^licen[cs]e(?:\.[^/]+)?$/i.test(file.path));
  if (!hasLicenseField && !hasLicenseFile) {
    failures.push(`${label}: tarball needs a license file or a license field`);
  }

  for (const file of normalizedFiles) {
    const parts = file.path.split('/');
    for (let i = 0; i < parts.length - 1; i += 1) {
      const segment = parts[i];
      if (FORBIDDEN_DIRS.has(segment)) {
        const dirPrefix = parts.slice(0, i + 1).join('/');
        if (!isListedInFiles(dirPrefix, pkg.files)) {
          failures.push(`${label}: forbidden path under ${segment}/ in tarball: ${file.path}`);
        }
        break;
      }
    }

    if (parts.some((segment) => segment.startsWith('.env'))) {
      failures.push(`${label}: forbidden .env file in tarball: ${file.path}`);
    }
    const lower = file.path.toLowerCase();
    if (lower.endsWith('.pem') || lower.endsWith('.key')) {
      failures.push(`${label}: forbidden key/certificate file in tarball: ${file.path}`);
    }
    if (parts.slice(0, -1).includes('.tmp')) {
      failures.push(`${label}: forbidden .tmp/ entry in tarball: ${file.path}`);
    }
    if (parts.slice(0, -1).includes('node_modules')) {
      failures.push(`${label}: forbidden node_modules/ entry in tarball: ${file.path}`);
    }
    if (file.size > MAX_TARBALL_FILE_BYTES) {
      failures.push(`${label}: file exceeds 2 MiB (${file.size} bytes): ${file.path}`);
    }
  }

  if (!hasLicenseField) {
    failures.push(`${label}: package.json needs a license field`);
  }

  const publishConfig =
    pkg.publishConfig && typeof pkg.publishConfig === 'object'
      ? /** @type {Record<string, unknown>} */ (pkg.publishConfig)
      : null;

  if (publishConfig?.access !== 'public') {
    failures.push(`${label}: publishConfig.access must equal "public"`);
  }

  if (typeof publishConfig?.provenance !== 'boolean') {
    failures.push(`${label}: publishConfig.provenance must be a boolean`);
  } else if (publicMode && publishConfig.provenance !== true) {
    failures.push(`${label}: publishConfig.provenance must be true with --public`);
  } else if (!publicMode && publishConfig.provenance !== false) {
    failures.push(`${label}: publishConfig.provenance must be false without --public`);
  }

  const repository =
    pkg.repository && typeof pkg.repository === 'object'
      ? /** @type {Record<string, unknown>} */ (pkg.repository)
      : null;
  if (!repository || typeof repository.url !== 'string' || !GITHUB_REPO_URL.test(repository.url)) {
    failures.push(`${label}: repository.url must match git+https://github.com/<owner>/<repo>.git`);
  }
  if (relativeDir !== undefined && repository?.directory !== relativeDir) {
    failures.push(`${label}: repository.directory must equal "${relativeDir}"`);
  }

  for (const field of ['dependencies', 'optionalDependencies', 'devDependencies']) {
    const deps = pkg[field];
    if (!deps || typeof deps !== 'object') continue;
    for (const [depName, range] of Object.entries(deps)) {
      if (typeof range !== 'string' || !EXACT_SEMVER.test(range)) {
        failures.push(`${label}: ${field}.${depName} must be an exact version (got ${String(range)})`);
      }
    }
  }

  return failures;
}

/**
 * Discover all non-private workspace packages from the root package.json `workspaces` field.
 * @param {string} root
 * @returns {Array<{ dir: string, relativeDir: string, pkg: Record<string, unknown> }>}
 */
export function discoverPublishablePackages(root) {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const patterns = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : [];
  /** @type {Map<string, { dir: string, relativeDir: string, pkg: Record<string, unknown> }>} */
  const found = new Map();

  /** @param {string} dir */
  const maybeAdd = (dir) => {
    const manifestPath = path.join(dir, 'package.json');
    if (!fs.existsSync(manifestPath)) return;
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (pkg.private === true) return;
    const relativeDir = path.relative(root, dir).split(path.sep).join('/');
    found.set(relativeDir, { dir, relativeDir, pkg });
  };

  for (const rawPattern of patterns) {
    if (typeof rawPattern !== 'string') continue;
    const pattern = rawPattern.replace(/\/+$/, '');
    if (pattern.endsWith('/*')) {
      const parent = path.join(root, pattern.slice(0, -2));
      if (!fs.existsSync(parent)) continue;
      for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) maybeAdd(path.join(parent, entry.name));
      }
    } else if (!pattern.includes('*')) {
      maybeAdd(path.join(root, pattern));
    }
  }

  return [...found.values()].sort((a, b) => a.relativeDir.localeCompare(b.relativeDir));
}

/**
 * @param {{ dir: string, relativeDir: string, pkg: Record<string, unknown> }} pkgInfo
 * @returns {string}
 */
function defaultPackRunner(pkgInfo) {
  const res = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: pkgInfo.dir,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`npm pack failed in ${pkgInfo.relativeDir}: ${res.stderr || res.stdout}`);
  }
  return res.stdout;
}

/**
 * @param {{
 *   root: string,
 *   publicMode?: boolean,
 *   packRunner?: (pkgInfo: { dir: string, relativeDir: string, pkg: Record<string, unknown> }) => string,
 * }} options
 * @returns {{ packages: Array<{ dir: string, relativeDir: string, pkg: Record<string, unknown> }>, failures: string[] }}
 */
export function checkWorkspacePublish({ root, publicMode = false, packRunner = defaultPackRunner }) {
  const packages = discoverPublishablePackages(root);
  /** @type {string[]} */
  const failures = [];

  for (const pkgInfo of packages) {
    const pkgName = typeof pkgInfo.pkg.name === 'string' ? pkgInfo.pkg.name : pkgInfo.relativeDir;
    let tarballFiles;
    try {
      const stdout = packRunner(pkgInfo);
      tarballFiles = parsePackJson(stdout, pkgName);
    } catch (error) {
      failures.push(`${pkgName} (${pkgInfo.relativeDir}): ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    const { files: diskFiles, dirs: diskDirs } = collectDiskEntries(pkgInfo.dir);
    failures.push(
      ...checkPackagePublish({
        pkg: pkgInfo.pkg,
        relativeDir: pkgInfo.relativeDir,
        tarballFiles,
        diskFiles,
        diskDirs,
        publicMode,
      }),
    );
  }

  return { packages, failures };
}
