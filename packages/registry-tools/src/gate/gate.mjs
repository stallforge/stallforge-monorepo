// Automated registry gate: ten checks, plain messages, no plugin scripts.
import fs from 'node:fs';
import path from 'node:path';
import { checkPlugin as defaultCheckPlugin } from '#cli';
import { sha256 } from '#cli/bundle';
import { checkDependencyAudit } from './audit.mjs';
import { checkFilePolicy } from './files.mjs';
import { checkLicense, fail, pass, skip } from './license.mjs';
import { checkSlotSuites } from './slots.mjs';

const REQUIRED_NO_SKIP = new Set(['manifest', 'build-twice', 'capabilities', 'imports', 'license', 'file-policy']);

export { fail, pass, skip };

export function capabilityChecks(result) {
  const unused = (result.warnings ?? []).filter((line) => line.includes(': unused-capability:'));
  const undeclared = (result.errors ?? []).filter((line) => line.includes(': undeclared-capability:'));
  if (unused.length === 0 && undeclared.length === 0) {
    return [pass('capabilities', `declares exactly the ${(result.used ?? []).length} capabilities it uses`)];
  }
  return [fail('capabilities', [...undeclared, ...unused].map((line) => line.replace(/^[^:]+: /, '')).join('; '))];
}

function importFindings(result) {
  const rules = [
    'forbidden-import',
    'forbidden-global',
    'eval',
    'bare-specifier',
    'sdk-runtime-import',
    'dynamic-import',
  ];
  return (result.errors ?? []).filter((line) => rules.some((rule) => line.includes(rule)));
}

export function importsCheck(result) {
  const hits = importFindings(result);
  if (hits.length === 0) return pass('imports', 'no forbidden imports or globals');
  return fail('imports', hits.map((line) => line.replace(/^[^:]+: /, '')).join('; '));
}

export function manifestCheck(result) {
  const schemaErrors = (result.errors ?? []).filter(
    (line) =>
      !line.includes(': build failed:') &&
      !line.includes(': rebuild differs:') &&
      !line.includes(': undeclared-capability:') &&
      !importFindings({ errors: [line] }).length &&
      !line.includes('is installed but') &&
      !line.includes(': entry:'),
  );
  // Manifest / schema / missing entry problems before a successful parse.
  const manifestProblems = (result.errors ?? []).filter((line) => {
    if (line.includes(': build failed:') || line.includes(': rebuild differs:')) return false;
    if (line.includes(': undeclared-capability:')) return false;
    if (importFindings({ errors: [line] }).length) return false;
    if (line.includes('unused-capability')) return false;
    return true;
  });
  if (!result.manifest) {
    const first = manifestProblems[0] ?? result.errors?.[0] ?? 'manifest invalid';
    return fail('manifest', first.replace(/^[^:]+: /, ''));
  }
  if (schemaErrors.length > 0 && !result.bundle) {
    // Prefer schema wording when build never ran due to bad manifest fields already reported.
  }
  return pass('manifest', 'plugin.json matches the manifest schema');
}

/** @param {any} result @param {string[] | null | undefined} [hashes] */
export function buildTwiceCheck(result, hashes = null) {
  const rebuild = (result.errors ?? []).find((line) => line.includes(': rebuild differs:'));
  if (rebuild) {
    return fail('build-twice', rebuild.replace(/^[^:]+: /, ''));
  }
  if (hashes && hashes.length >= 2 && new Set(hashes).size > 1) {
    return fail('build-twice', `clean builds gave ${hashes.join(' and ')}; a bundle must rebuild byte for byte`);
  }
  if (!result.bundle) {
    const buildFail = (result.errors ?? []).find((line) => line.includes(': build failed:'));
    if (buildFail) return fail('build-twice', buildFail.replace(/^[^:]+: /, ''));
    return fail('build-twice', 'build did not produce a bundle');
  }
  return pass('build-twice', 'two clean builds matched byte for byte');
}

function shortHash(value) {
  return typeof value === 'string' ? value.slice(0, 12) : String(value).slice(0, 12);
}

export function versionImmutableCheck({ entry, previousIndex }) {
  if (!previousIndex || !Array.isArray(previousIndex.plugins)) {
    return pass('version-immutable', 'new version');
  }
  const prior = previousIndex.plugins.find((row) => row.name === entry.name && row.version === entry.version);
  if (!prior) return pass('version-immutable', 'new version');
  const was = prior.bundle?.sha256;
  const now = entry.bundle?.sha256;
  if (typeof was !== 'string' || typeof now !== 'string') {
    return fail('version-immutable', 'previous index entry is missing a bundle hash');
  }
  if (was === now) return pass('version-immutable', 'bundle hash matches the published index');
  return fail(
    'version-immutable',
    `published ${entry.name}@${entry.version} hash ${shortHash(was)} differs from this build ${shortHash(now)}; publish a new version instead`,
  );
}

export async function sourcePinCheck({ pointer, version, sourceDir, runners }) {
  const row = pointer.versions.find((item) => item.version === version);
  if (!row) return fail('source-pin', `pointer has no version ${version}`);
  const remote = await runners.git(['ls-remote', '--tags', pointer.repository], {
    cwd: sourceDir,
    timeoutMs: 60_000,
  });
  if (remote.code !== 0) {
    return fail('source-pin', `could not list tags for ${pointer.repository}`);
  }
  const needle = `refs/tags/${row.tag}`;
  const lines = remote.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const hit = lines.find((line) => line.endsWith(needle) || line.endsWith(`${needle}^{}`));
  if (!hit) return fail('source-pin', `tag ${row.tag} is missing on ${pointer.repository}`);
  const tagCommit = hit.split(/\s+/)[0]?.toLowerCase();
  if (!tagCommit || tagCommit !== row.commit) {
    return fail(
      'source-pin',
      `tag ${row.tag} resolves to ${shortHash(tagCommit ?? 'missing')} but the pointer pins ${shortHash(row.commit)}`,
    );
  }
  const head = await runners.git(['rev-parse', 'HEAD'], { cwd: sourceDir, timeoutMs: 30_000 });
  const headCommit = head.stdout.trim().toLowerCase();
  if (head.code !== 0 || headCommit !== row.commit) {
    return fail(
      'source-pin',
      `checked-out HEAD ${shortHash(headCommit || 'missing')} differs from pointer commit ${shortHash(row.commit)}`,
    );
  }
  return pass('source-pin', `tag ${row.tag} matches commit ${shortHash(row.commit)}`);
}

function finalizeOk(checks) {
  for (const check of checks) {
    if (check.status === 'fail') return false;
    if (check.status === 'skip' && REQUIRED_NO_SKIP.has(check.id)) return false;
  }
  return true;
}

/**
 * @param {{
 *   pointer: any,
 *   version: string,
 *   sourceDir: string,
 *   bundleDir: string,
 *   entry: any,
 *   previousIndex?: any,
 *   runners: { git: Function, npm: Function },
 *   checkPlugin?: Function,
 *   runSlotSuite?: Function,
 *   hasSuite?: Function,
 *   checkResult?: any,
 *   buildHashes?: string[] | null,
 * }} input
 */
export async function runGate(input) {
  const {
    pointer,
    version,
    sourceDir,
    bundleDir,
    entry,
    previousIndex = null,
    runners,
    checkPlugin = defaultCheckPlugin,
    runSlotSuite,
    hasSuite,
    checkResult = null,
    buildHashes = null,
  } = input;

  const name = pointer.name;
  /** @type {{ id: string, status: string, message: string }[]} */
  const checks = [];

  checks.push(await sourcePinCheck({ pointer, version, sourceDir, runners }));

  const result =
    checkResult ??
    (await checkPlugin(sourceDir, { builds: 2 }).catch((error) => ({
      name,
      raw: null,
      manifest: null,
      errors: [`${name}: build failed: ${error.message ?? String(error)}`],
      warnings: [],
      bundle: null,
      used: [],
    })));

  const manifest = manifestCheck(result);
  checks.push(manifest);
  const manifestOk = manifest.status === 'pass';

  if (!manifestOk) {
    checks.push(skip('build-twice', 'manifest invalid'));
    checks.push(skip('capabilities', 'manifest invalid'));
    checks.push(skip('imports', 'manifest invalid'));
    checks.push(skip('license', 'manifest invalid'));
    checks.push(skip('dependency-audit', 'manifest invalid'));
    checks.push(skip('slot-suites', 'manifest invalid'));
    checks.push(checkFilePolicy({ bundleDir }));
    checks.push(versionImmutableCheck({ entry, previousIndex }));
    // Required checks that skipped count as fail via finalizeOk.
    return { ok: finalizeOk(checks), name, version, checks };
  }

  checks.push(buildTwiceCheck(result, buildHashes));
  checks.push(...capabilityChecks(result));
  checks.push(importsCheck(result));
  checks.push(checkLicense({ license: result.manifest.license, sourceDir }));
  checks.push(await checkDependencyAudit({ sourceDir, runners }));
  /** @type {{ manifest: any, bundleDir: string, runSlotSuite?: any, hasSuite?: any }} */
  const slotInput = { manifest: result.manifest, bundleDir };
  if (runSlotSuite) slotInput.runSlotSuite = runSlotSuite;
  if (hasSuite) slotInput.hasSuite = hasSuite;
  checks.push(await checkSlotSuites(slotInput));
  checks.push(checkFilePolicy({ bundleDir }));
  checks.push(versionImmutableCheck({ entry, previousIndex }));

  return { ok: finalizeOk(checks), name, version, checks };
}

export function entryBundleHash(entry) {
  return entry?.bundle?.sha256 ?? null;
}

export function hashFile(filePath) {
  return sha256(fs.readFileSync(filePath));
}

export function resolveSourceDir(workRoot, pointerPath) {
  const base = path.resolve(workRoot);
  if (!pointerPath) return base;
  const joined = path.resolve(base, pointerPath);
  if (joined !== base && !joined.startsWith(base + path.sep)) {
    throw new Error(`source path ${pointerPath} leaves the work folder`);
  }
  return joined;
}
