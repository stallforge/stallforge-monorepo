import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateManifestText } from '#contracts/src/manifest/validate.mjs';
import { BUNDLER, BUNDLER_VERSION } from './build.mjs';

export const BUNDLE_FORMAT = 1;
export const BUNDLE_FILES = Object.freeze({
  bundle: 'index.mjs',
  manifest: 'plugin.json',
  entry: 'registry-entry.json',
});

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');
export const bundleDirName = (manifest) => `${manifest.name}-${manifest.version}`;
// The source manifest with only the entry changed; key order is kept so the same source gives the same bytes.
export const manifestText = (raw) => `${JSON.stringify({ ...raw, entry: BUNDLE_FILES.bundle }, null, 2)}\n`;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** @param {{ manifest: any, bundle: Uint8Array, manifestBytes: Uint8Array, sourceTag?: string | null }} input */
export function registryEntry({ manifest, bundle, manifestBytes, sourceTag = null }) {
  return {
    format: BUNDLE_FORMAT,
    name: manifest.name,
    version: manifest.version,
    type: manifest.type,
    license: manifest.license,
    sdk: manifest.sdk,
    capabilities: [...manifest.capabilities].sort(byText),
    network_domains: [...manifest.network.domains].sort(byText),
    slots: manifest.slots.map((item) => ({ slot: item.slot, mode: item.mode })).sort((a, b) => byText(a.slot, b.slot)),
    bundle: { file: BUNDLE_FILES.bundle, sha256: sha256(bundle), bytes: bundle.length },
    manifest: { file: BUNDLE_FILES.manifest, sha256: sha256(manifestBytes), bytes: manifestBytes.length },
    toolchain: { bundler: BUNDLER, version: BUNDLER_VERSION, format: 'esm', minify: true },
    source_tag: sourceTag,
  };
}

/** Copies each publishable route's allow-list file from the plugin source into the bundle folder. */
function copyPublicFieldFiles(manifest, sourceDir, dir) {
  if (typeof sourceDir !== 'string' || sourceDir === '') return;
  const base = fs.realpathSync(sourceDir);
  for (const route of manifest.routes ?? []) {
    if (route.policy !== 'publishable' || typeof route.public_fields !== 'string') continue;
    const from = path.join(base, route.public_fields);
    const real = fs.realpathSync(from);
    if (real !== base && !real.startsWith(base + path.sep)) {
      throw new Error(`public_fields ${route.public_fields} leaves the plugin folder`);
    }
    const to = path.join(dir, route.public_fields);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(real, to);
  }
}

// Replaces only outRoot/NAME-VERSION. Nothing is sent anywhere.
/** @param {{ outRoot: string, raw: any, manifest: any, bundle: Uint8Array, sourceTag?: string | null, sourceDir?: string | null }} input */
export function writeBundle({ outRoot, raw, manifest, bundle, sourceTag = null, sourceDir = null }) {
  const dir = path.join(outRoot, bundleDirName(manifest));
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const manifestBytes = Buffer.from(manifestText(raw));
  const entry = registryEntry({ manifest, bundle, manifestBytes, sourceTag });
  fs.writeFileSync(path.join(dir, BUNDLE_FILES.bundle), bundle);
  fs.writeFileSync(path.join(dir, BUNDLE_FILES.manifest), manifestBytes);
  fs.writeFileSync(path.join(dir, BUNDLE_FILES.entry), `${JSON.stringify(entry, null, 2)}\n`);
  copyPublicFieldFiles(manifest, sourceDir, dir);
  return { dir, entry };
}

// Integrity and consistency of a bundle folder. Does not scan the code (validate does that).
export function verifyBundle(dir) {
  const problems = [];
  const read = (file) => {
    try {
      return fs.readFileSync(path.join(dir, file));
    } catch {
      problems.push(`${file} is missing`);
      return null;
    }
  };
  const entryBytes = read(BUNDLE_FILES.entry);
  const bundle = read(BUNDLE_FILES.bundle);
  const manifestBytes = read(BUNDLE_FILES.manifest);
  /** @type {any} */
  let entry = null;
  if (entryBytes) {
    try {
      entry = JSON.parse(entryBytes.toString('utf8'));
    } catch (error) {
      const err = /** @type {{ message?: string }} */ (error);
      problems.push(`${BUNDLE_FILES.entry} is not valid JSON (${err.message})`);
    }
  }
  const label = typeof entry?.name === 'string' ? entry.name : path.basename(path.resolve(dir));
  if (entry && bundle && manifestBytes) {
    if (entry.format !== BUNDLE_FORMAT)
      problems.push(`${BUNDLE_FILES.entry}: format ${entry.format} is not ${BUNDLE_FORMAT}`);
    if (entry.bundle?.sha256 !== sha256(bundle))
      problems.push(
        `${BUNDLE_FILES.bundle}: sha256 ${sha256(bundle)} does not match the registry entry (${entry.bundle?.sha256})`,
      );
    if (entry.bundle?.bytes !== bundle.length)
      problems.push(`${BUNDLE_FILES.bundle}: ${bundle.length} bytes, the registry entry says ${entry.bundle?.bytes}`);
    if (entry.manifest?.sha256 !== sha256(manifestBytes))
      problems.push(
        `${BUNDLE_FILES.manifest}: sha256 ${sha256(manifestBytes)} does not match the registry entry (${entry.manifest?.sha256})`,
      );
    const check = validateManifestText(manifestBytes.toString('utf8'));
    if (!check.ok) {
      problems.push(...check.errors.map((error) => `${BUNDLE_FILES.manifest}: ${error}`));
    } else {
      const manifest = check.manifest;
      if (manifest.entry !== BUNDLE_FILES.bundle)
        problems.push(`${BUNDLE_FILES.manifest}: entry is ${manifest.entry}, a bundle needs ${BUNDLE_FILES.bundle}`);
      if (entry.name !== manifest.name || entry.version !== manifest.version)
        problems.push(
          `${BUNDLE_FILES.entry} names ${entry.name} ${entry.version} but ${BUNDLE_FILES.manifest} is ${manifest.name} ${manifest.version}`,
        );
      if (JSON.stringify(entry.capabilities) !== JSON.stringify([...manifest.capabilities].sort(byText)))
        problems.push(`${BUNDLE_FILES.entry}: capabilities differ from ${BUNDLE_FILES.manifest}`);
      for (const route of manifest.routes ?? []) {
        if (route.policy !== 'publishable' || typeof route.public_fields !== 'string') continue;
        const fieldsPath = path.join(dir, route.public_fields);
        if (!fs.existsSync(fieldsPath) || !fs.statSync(fieldsPath).isFile()) {
          problems.push(`${route.public_fields}: allow-list file is missing from the bundle`);
        }
      }
    }
  }
  return { ok: problems.length === 0, problems: problems.map((problem) => `${label}: ${problem}`), entry };
}
