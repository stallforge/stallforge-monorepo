// Checks on one plugin folder, in the order the loader needs them. Nothing here imports plugin code.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { explainRange, sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { validateManifestText } from '#contracts/src/manifest/validate.mjs';
import { formatFinding, scan } from '#sdk/scan';
import { LoadRefusal } from './result.mjs';

const HEX64 = /^[0-9a-f]{64}$/;
export const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const sorted = (list) => (list === undefined ? [] : Array.isArray(list) ? [...list].sort() : null);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const within = (dir, file) => {
  const relative = path.relative(dir, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};

/** Manifest schema check. The folder name never decides the plugin name: the list entry and the manifest must agree. */
export function readManifest(entry) {
  let bytes;
  try {
    bytes = fs.readFileSync(path.join(entry.dir, 'plugin.json'));
  } catch (error) {
    const err = /** @type {{ code?: string }} */ (error);
    throw new LoadRefusal(
      entry.name,
      'manifest_invalid',
      'manifest_unreadable',
      `plugin.json cannot be read (${err.code ?? 'error'})`,
    );
  }
  const check = validateManifestText(bytes.toString('utf8'));
  if (!check.ok)
    throw new LoadRefusal(
      entry.name,
      'manifest_invalid',
      'manifest_invalid',
      `the manifest is invalid: ${check.errors.join('; ')}`,
      { errors: check.errors },
    );
  if (check.manifest.name !== entry.name) {
    throw new LoadRefusal(
      entry.name,
      'manifest_invalid',
      'name_mismatch',
      `the plugin list names it ${entry.name} but its manifest names it ${check.manifest.name}`,
    );
  }
  return { manifest: check.manifest, manifestBytes: bytes };
}

export function checkSdkRange(entry, manifest, sdkVersion) {
  if (!sdkSatisfies(manifest.sdk, sdkVersion))
    throw new LoadRefusal(entry.name, 'sdk_range_not_supported', 'sdk_range', explainRange(manifest.sdk, sdkVersion));
}

function entryProblems(reg, manifest, manifestBytes) {
  if (reg === null || typeof reg !== 'object' || reg.format !== 1) return ['format must be 1'];
  const out = [];
  for (const key of ['name', 'version', 'type', 'sdk'])
    if (reg[key] !== manifest[key]) out.push(`${key} differs from the manifest`);
  if (!same(sorted(reg.capabilities), sorted(manifest.capabilities))) out.push('capabilities differ from the manifest');
  if (!same(sorted(reg.network_domains), sorted(manifest.network?.domains)))
    out.push('network domains differ from the manifest');
  const claims = (manifest.slots ?? []).map((claim) => `${claim.slot}:${claim.mode}`).sort();
  const listed = Array.isArray(reg.slots) ? reg.slots.map((claim) => `${claim?.slot}:${claim?.mode}`).sort() : null;
  if (!same(listed, claims)) out.push('slots differ from the manifest');
  if (reg.manifest?.sha256 !== sha256Hex(manifestBytes) || reg.manifest?.bytes !== manifestBytes.length)
    out.push('the manifest hash does not match plugin.json');
  if (manifest.entry !== undefined) {
    const bundle = reg.bundle;
    if (!HEX64.test(bundle?.sha256 ?? '') || !Number.isInteger(bundle?.bytes) || bundle.file !== manifest.entry)
      out.push('the bundle record is malformed');
  }
  return out;
}

/**
 * Verifies the registry entry against the manifest and the bundle bytes against the entry hash. The hash is taken over
 * the exact bytes that are scanned and later imported.
 */
export function readBundle(entry, manifest, manifestBytes) {
  let reg;
  try {
    reg = JSON.parse(fs.readFileSync(path.join(entry.dir, 'registry-entry.json'), 'utf8'));
  } catch {
    throw new LoadRefusal(
      entry.name,
      'precondition_failed',
      'bundle_missing',
      'registry-entry.json is missing or is not JSON',
    );
  }
  const problems = entryProblems(reg, manifest, manifestBytes);
  if (problems.length > 0)
    throw new LoadRefusal(
      entry.name,
      'precondition_failed',
      'entry_mismatch',
      `registry-entry.json does not match the plugin: ${problems.join('; ')}`,
      { problems },
    );
  if (manifest.entry === undefined) return { reg, source: null, file: null, sha256: null };
  const file = [`${reg.bundle.sha256}.mjs`, manifest.entry]
    .map((name) => path.join(entry.dir, name))
    .find((candidate) => within(entry.dir, candidate) && fs.existsSync(candidate));
  if (file === undefined)
    throw new LoadRefusal(
      entry.name,
      'precondition_failed',
      'bundle_missing',
      `the bundle ${reg.bundle.sha256}.mjs (or ${manifest.entry}) is not in the plugin folder`,
    );
  const bytes = fs.readFileSync(file);
  const actual = sha256Hex(bytes);
  if (actual !== reg.bundle.sha256 || bytes.length !== reg.bundle.bytes) {
    throw new LoadRefusal(
      entry.name,
      'precondition_failed',
      'bundle_hash_mismatch',
      `the bundle hash ${actual.slice(0, 12)} does not match the registry entry hash ${reg.bundle.sha256.slice(0, 12)}`,
    );
  }
  return { reg, source: bytes.toString('utf8'), file, sha256: actual };
}

/**
 * Safety scan of the verified bytes. Errors refuse the plugin; warnings (a declared but unused capability) are returned.
 * @param {any} entry
 * @param {any} manifest
 * @param {string | null} source
 * @param {{ profile?: string }} [options]
 */
export function scanBundle(entry, manifest, source, options = {}) {
  if (source === null) return { warnings: [], used: [] };
  const profile = options.profile;
  const result = scan(source, { capabilities: manifest.capabilities, profile });
  if (!result.ok) {
    const lines = result.errors.map((finding) => formatFinding(finding, 'bundle'));
    throw new LoadRefusal(
      entry.name,
      'precondition_failed',
      'scan_failed',
      `the bundle failed the safety scan: ${lines.join('; ')}`,
      {
        findings: result.errors.map((finding) => ({ rule: finding.rule, line: finding.line })),
      },
    );
  }
  return {
    warnings: result.warnings.map((finding) => formatFinding(finding, 'bundle')),
    used: result.used_capabilities,
  };
}
