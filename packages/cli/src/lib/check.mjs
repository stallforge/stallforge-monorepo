import fs from 'node:fs';
import path from 'node:path';
import { describeProblems, validateAdminModules } from '#contracts/admin/module-validate';
import { scan } from '#sdk/scan';
import { BUNDLER, BUNDLER_PIN, BUNDLER_VERSION, buildBundle } from './build.mjs';
import { sha256 } from './bundle.mjs';
import { readManifest } from './inspect.mjs';
import { SDK_PACKAGE } from './names.mjs';

const CAPABILITY_RULES = new Set(['undeclared-capability', 'unused-capability']);
const where = (name, finding) =>
  `${name}: index.mjs:${finding.line}:${finding.column} ${finding.rule}: ${finding.message}`;

export function rebuildProblem(name, hashes) {
  return new Set(hashes).size > 1
    ? `${name}: rebuild differs: clean builds gave ${hashes.join(' and ')}; a bundle must rebuild byte for byte`
    : null;
}

/** Scan profile for official plugin kinds that need Node built-ins beyond the default set. */
function scanProfile(manifest) {
  if (manifest?.type === 'database') return 'database-driver';
  if (manifest?.type === 'file-storage') return 'storage';
  return undefined;
}

// Scans the built bundle (what ships) and, when given, the source entry (capability use survives there in full).
// Capability findings are derived here so every message names the capability.
/** @param {{ name: string, manifest: any, bundleText: string, sourceText?: string | null }} input */
export function scanBundle({ name, manifest, bundleText, sourceText = null }) {
  const declared = manifest.capabilities;
  const profile = scanProfile(manifest);
  const bundle = scan(bundleText, { capabilities: declared, profile });
  const used = new Set(bundle.used_capabilities);
  if (sourceText !== null)
    for (const item of scan(sourceText, { capabilities: declared, allowRelative: true, profile }).used_capabilities)
      used.add(item);
  const errors = bundle.errors
    .filter((finding) => !CAPABILITY_RULES.has(finding.rule))
    .map((finding) => where(name, finding));
  for (const capability of [...used].sort()) {
    if (!declared.includes(capability))
      errors.push(`${name}: undeclared-capability: the code uses ${capability} but plugin.json does not declare it`);
  }
  if (bundle.imports.includes(SDK_PACKAGE)) {
    errors.push(
      `${name}: sdk-runtime-import: the bundle imports ${SDK_PACKAGE} at run time; the host passes the SDK in through ctx, so import types only (import type)`,
    );
  }
  const warnings = declared
    .filter((capability) => !used.has(capability))
    .map((capability) => `${name}: unused-capability: plugin.json declares ${capability} but the code never uses it`);
  return { errors, warnings, used: [...used].sort() };
}

// Manifest, SDK range, build, scan and capability use of a plugin source folder. builds is 1 for validate and 2 for publish.
export async function checkPlugin(dir, { builds = 1 } = {}) {
  const read = readManifest(dir);
  /** @type {{ name: string, raw: any, manifest: any, errors: string[], warnings: string[], bundle: Buffer | null, used: string[] }} */
  const result = {
    name: read.name,
    raw: read.raw,
    manifest: read.manifest,
    errors: [...read.errors],
    warnings: [],
    bundle: null,
    used: [],
  };
  if (!read.manifest || read.manifest.entry === undefined) return result;
  const entryFile = path.resolve(dir, read.manifest.entry);
  if (!fs.existsSync(entryFile)) {
    result.errors.push(`${read.name}: entry: ${read.manifest.entry} does not exist`);
    return result;
  }
  if (BUNDLER_VERSION !== BUNDLER_PIN) {
    result.errors.push(
      `${read.name}: ${BUNDLER} ${BUNDLER_VERSION} is installed but ${BUNDLER_PIN} is pinned; install the pinned version before building`,
    );
    return result;
  }
  const hashes = [];
  try {
    for (let index = 0; index < builds; index += 1) {
      const bytes = await buildBundle(dir, read.manifest.entry, index);
      hashes.push(sha256(bytes));
      if (index === 0) result.bundle = bytes;
    }
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    result.errors.push(`${read.name}: build failed: ${String(err?.message ?? error).split('\n')[0]}`);
    result.bundle = null;
    return result;
  }
  const different = rebuildProblem(read.name, hashes);
  if (different) result.errors.push(different);
  const scanned = scanBundle({
    name: read.name,
    manifest: read.manifest,
    bundleText: /** @type {Buffer} */ (result.bundle).toString('utf8'),
    sourceText: fs.readFileSync(entryFile, 'utf8'),
  });
  result.errors.push(...scanned.errors);
  result.warnings.push(...scanned.warnings);
  result.used = scanned.used;
  const moduleProblems = validateAdminModules({ manifest: read.manifest, dir });
  for (const line of describeProblems(moduleProblems)) {
    result.errors.push(`${read.name}: ${line}`);
  }
  return result;
}
