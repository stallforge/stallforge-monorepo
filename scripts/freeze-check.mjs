// The freeze gate. Usage: node scripts/freeze-check.mjs [--repos <folder>] [--release <version>] [--skip-tests] [--json]
// Exit codes: 0 no failure, nothing blocked and the tests ran; 1 a failure; 2 blocked (on the owner, or a gap) or the
// tests were not run. A run with --skip-tests never prints that the freeze is ready.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const result = (id, status, message) => ({ id, status, message });
const filled = (value) => typeof value === 'string' && value.trim() !== '';

// The name gate: stops until the npm scope is registered, or the owner records a waiver.
// The GitHub organization is already registered and the project has no domain, so neither is checked.
export function checkNameGate(gates) {
  const name = gates?.name ?? {};
  if (name.npm_scope_registered === true) return result('name-gate', 'pass', 'the npm scope is registered');
  const waiver = name.owner_waiver;
  if (waiver && filled(waiver.by) && filled(waiver.date) && filled(waiver.reason)) {
    return result('name-gate', 'pass', `owner waiver recorded by ${waiver.by} on ${waiver.date}: ${waiver.reason}`);
  }
  return result(
    'name-gate',
    'blocked',
    'stop: register the npm scope, or record an owner waiver (by, date and reason) in freeze/owner-gates.json',
  );
}

// The provisional-money gate. A release of 1.0 or later needs a recorded human spot-check of at least 10 vectors.
export function checkMoneyGate(gates, specText, release) {
  const provisional = /\*\*Status: provisional\.\*\*/.test(specText ?? '');
  const spot = gates?.money_spot_check ?? {};
  if (spot.done === true) {
    const vectors = Array.isArray(spot.vectors_checked) ? new Set(spot.vectors_checked) : new Set();
    if (!filled(spot.by) || !filled(spot.date) || vectors.size < 10) {
      return result(
        'money-gate',
        'fail',
        'the spot-check record is incomplete: by, date and at least 10 distinct vector ids are required',
      );
    }
    return result(
      'money-gate',
      'pass',
      provisional
        ? `spot-check recorded by ${spot.by}; the spec may now drop its provisional marker`
        : `spot-check recorded by ${spot.by}`,
    );
  }
  if (!provisional)
    return result('money-gate', 'fail', 'the money spec is not marked provisional but no human spot-check is recorded');
  if (release && Number(String(release).split('.')[0]) >= 1) {
    return result(
      'money-gate',
      'fail',
      `money code cannot be released as ${release} before the human spot-check is recorded`,
    );
  }
  return result(
    'money-gate',
    'warn',
    'the money spec is provisional: the human spot-check is open and is required before 1.0',
  );
}

// No package may be publishable while the name gate has not passed.
export function checkPrivate(packages, nameStatus) {
  if (nameStatus === 'pass') return result('private-packages', 'pass', 'the name gate passed');
  const open = packages.filter((item) => item.private !== true).map((item) => item.name);
  return open.length === 0
    ? result('private-packages', 'pass', 'every package is private')
    : result('private-packages', 'fail', `publishable before the name gate passed: ${open.join(', ')}`);
}

// Pre-1.0 the contracts surface and the SDK share one version, including the public-surface list.
export function checkLockstep(versions) {
  const values = Object.values(versions);
  return new Set(values).size === 1
    ? result('lockstep-versions', 'pass', `all at ${values[0]}`)
    : result('lockstep-versions', 'fail', `versions differ: ${JSON.stringify(versions)}`);
}

// Versions inside one Changesets group must match; groups are independent (platform vs tools).
export function checkLockstepGroups(versions) {
  const groups = new Map();
  for (const item of versions) {
    if (!groups.has(item.group)) groups.set(item.group, new Map());
    groups.get(item.group).set(item.repo, item.version);
  }
  const bad = [...groups]
    .filter(([, members]) => new Set(members.values()).size > 1)
    .map(([group, members]) => ({ group, versions: Object.fromEntries(members) }));
  return bad.length === 0
    ? result(
        'lockstep-groups',
        'pass',
        [...new Set(versions.map((item) => `${item.group} ${item.version}`))].join(', '),
      )
    : result('lockstep-groups', 'fail', `versions differ inside a group: ${JSON.stringify(bad)}`);
}

// Every slot in the registry has exactly one suite file and no suite file is for an unknown slot.
export function checkSuites(slotNames, suiteFiles) {
  const wanted = slotNames.map((name) => `${name}.suite.mjs`);
  const missing = wanted.filter((file) => !suiteFiles.includes(file));
  const extra = suiteFiles.filter((file) => !wanted.includes(file));
  if (missing.length === 0 && extra.length === 0) {
    return result('slot-suites', 'pass', `${slotNames.length} slots, ${suiteFiles.length} suite files`);
  }
  return result(
    'slot-suites',
    'fail',
    `missing: ${missing.join(', ') || 'none'}; not in the registry: ${extra.join(', ') || 'none'}`,
  );
}

export function checkOwnerActions(gates) {
  const open = Object.entries(gates?.owner_actions ?? {})
    .filter(([, done]) => done !== true)
    .map(([key]) => key);
  return open.length === 0
    ? result('owner-actions', 'pass', 'every owner action is recorded as done')
    : result('owner-actions', 'warn', `open owner actions: ${open.join(', ')} (see freeze/OWNER-ACTIONS.md)`);
}

export const PHASE_NODES = ['26.13.0', '24.15.0'];

// Missing keys count as open; only the owner writes them into freeze/owner-gates.json.
export const PHASE_OWNER_ACTIONS = [
  'package_list_approved',
  'trusted_publishing_configured',
  'first_monorepo_publish_done',
  'release_enabled_set',
];

// Postgres-release owner keys for the monorepo. Publish of database-postgres is out of scope
// (bundled in the runtime image only). Second-vendor keys are strings checked separately.
export const POSTGRES_RELEASE_OWNER_ACTIONS = ['rls_default_decided'];

/**
 * pinFile: path to runtime image-plugins.json (or null)
 * printedHash: hex from the plugin's print-hash tool (or null when not built)
 */
export function checkPluginPin({ pinFile, printedHash, plugin = 'database-postgres' }) {
  if (printedHash === null || printedHash === undefined)
    return result('plugin-pin', 'not_run', 'the plugin has no build hash to compare');
  if (!pinFile || !fs.existsSync(pinFile)) return result('plugin-pin', 'fail', 'the runtime image pin file is missing');
  let pins;
  try {
    pins = JSON.parse(fs.readFileSync(pinFile, 'utf8'));
  } catch (error) {
    return result('plugin-pin', 'fail', `pin file unreadable: ${error.message}`);
  }
  let expected = null;
  if (Array.isArray(pins?.plugins)) {
    const hit = pins.plugins.find((item) => item?.name === plugin);
    expected = typeof hit?.sha256 === 'string' ? hit.sha256 : null;
  } else {
    const entry = pins?.[plugin] ?? pins?.pins?.[plugin];
    expected = typeof entry === 'string' ? entry : (entry?.sha256 ?? null);
  }
  if (!expected) return result('plugin-pin', 'fail', `pin file has no entry for ${plugin}`);
  return expected === printedHash
    ? result('plugin-pin', 'pass', `${plugin} hash matches the image pin`)
    : result('plugin-pin', 'fail', `${plugin} hash differs from the image pin`);
}

/** Second vendor result or a waiver of at least 40 characters. Gates file is read only. */
export function checkSecondVendor(gates) {
  const actions = gates?.owner_actions ?? {};
  const resultText = actions.second_vendor_result;
  const waiver = actions.second_vendor_waiver;
  if (typeof resultText === 'string' && resultText.trim().length > 0)
    return result('second-vendor', 'pass', `vendor result recorded: ${resultText.trim().slice(0, 80)}`);
  if (typeof waiver === 'string' && waiver.trim().length >= 40)
    return result('second-vendor', 'warn', 'one vendor (waiver recorded)');
  if (typeof waiver === 'string' && waiver.trim().length > 0 && waiver.trim().length < 40)
    return result('second-vendor', 'fail', 'second_vendor_waiver must be at least 40 characters');
  return result('second-vendor', 'fail', 'neither second_vendor_result nor second_vendor_waiver is set');
}

/**
 * scriptResults: [{ id, status: 'pass'|'fail'|'not_run'|'warn', message }]
 * Typically check:all, check:n1, and optionally test:pg.
 */
export function checkPostgresRuntimeScripts(scriptResults) {
  const failed = scriptResults.filter((item) => item.status === 'fail');
  if (failed.length > 0)
    return result('postgres-runtime', 'fail', failed.map((item) => `${item.id}: ${item.message}`).join('; '));
  const warnings = scriptResults.filter((item) => item.status === 'not_run' || item.status === 'warn');
  if (warnings.length > 0)
    return result('postgres-runtime', 'warn', warnings.map((item) => `${item.id}: ${item.message}`).join('; '));
  return result('postgres-runtime', 'pass', scriptResults.map((item) => item.id).join(', '));
}

export function checkPostgresReleaseOwnerActions(gates) {
  const done = gates?.owner_actions ?? {};
  const open = POSTGRES_RELEASE_OWNER_ACTIONS.filter((key) => done[key] !== true);
  const vendorOpen =
    !(typeof done.second_vendor_result === 'string' && done.second_vendor_result.trim()) &&
    !(typeof done.second_vendor_waiver === 'string' && done.second_vendor_waiver.trim().length >= 40);
  if (vendorOpen) open.push('second_vendor_result|second_vendor_waiver');
  return open.length === 0
    ? result('postgres-release-owner-actions', 'pass', 'every postgres release owner action is recorded')
    : result('postgres-release-owner-actions', 'warn', `open owner actions: ${open.join(', ')}`);
}

/** Parse sha256 from print-hash stdout (ignores the trailing bytes line). */
export function parsePrintedHash(stdout) {
  const match = String(stdout ?? '').match(/sha256\s+([a-f0-9]{64})/i);
  return match ? match[1] : null;
}

// report: { slots: [{ slot, ok, pending, failed }] }; expected: the slot names of the registry.
export function checkNoShapePending(report, expected) {
  const seen = new Set((report?.slots ?? []).map((item) => item.slot));
  const missing = expected.filter((name) => !seen.has(name));
  const pending = (report?.slots ?? []).filter((item) => item.pending).map((item) => item.slot);
  const failing = (report?.slots ?? [])
    .filter((item) => !item.ok && !item.pending)
    .map((item) => `${item.slot} (${(item.failed ?? []).join(', ')})`);
  if (missing.length + pending.length + failing.length === 0) {
    return result(
      'no-shape-pending',
      'pass',
      `${expected.length} slots run on their reference plugins, none reports shape pending`,
    );
  }
  return result(
    'no-shape-pending',
    'fail',
    `pending: ${pending.join(', ') || 'none'}; failing: ${failing.join(', ') || 'none'}; not run: ${missing.join(', ') || 'none'}`,
  );
}

// files: { label: text of a ci workflow or null }. The monorepo has one root CI.
export function checkCiMatrix(files, nodes = PHASE_NODES) {
  const problems = [];
  for (const [label, text] of Object.entries(files)) {
    if (text === null) problems.push(`${label}: no ci workflow`);
    else {
      for (const node of nodes)
        if (!text.includes(`"${node}"`)) problems.push(`${label}: Node ${node} is not in the matrix`);
      if (text.includes('continue-on-error')) problems.push(`${label}: continue-on-error hides a failure`);
      if (!text.includes('process.versions.node') || !text.includes('EXPECTED')) {
        problems.push(`${label}: no step asserts the Node version that runs`);
      }
    }
  }
  return problems.length === 0
    ? result(
        'ci-matrix',
        'pass',
        `${Object.keys(files).length} workflows run Node ${nodes.join(' and ')} with a version assert`,
      )
    : result('ci-matrix', 'fail', problems.join('; '));
}

const LINK_SECTIONS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

export function findFileLinks(pkg) {
  const found = [];
  for (const section of LINK_SECTIONS) {
    for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
      if (typeof spec === 'string' && spec.startsWith('file:')) found.push({ section, name, spec });
    }
  }
  return found;
}

// A package that will be published must not depend on a file link. Workspace versions replace file: links.
export function checkLinksPinned(packages, release) {
  const open = packages
    .filter((item) => item.private !== true && item.links.length > 0)
    .map((item) => `${item.name} (${item.links.join(', ')})`);
  if (open.length === 0) return result('links-pinned', 'pass', 'no published package depends on a file link');
  return result('links-pinned', release ? 'fail' : 'warn', `file links remain in: ${open.join('; ')}`);
}

export function checkPhaseOwnerActions(gates) {
  const done = gates?.owner_actions ?? {};
  const open = PHASE_OWNER_ACTIONS.filter((key) => done[key] !== true);
  return open.length === 0
    ? result('phase-owner-actions', 'pass', 'every phase owner action is recorded as done')
    : result('phase-owner-actions', 'warn', `open owner actions: ${open.join(', ')} (see freeze/OWNER-ACTIONS.md)`);
}

// Dropped in the monorepo: the old workspace-plan files (repos.json, sync, release, rename, cross-repo, publish
// template, polyrepo.code-workspace) are replaced by root npm test, Changesets and root CI.
export const WORKSPACE_ARTIFACTS = [];
export const WORKSPACE_FILE = null;

export function checkWorkspaceArtifacts(missing) {
  return missing.length === 0
    ? result('workspace-artifacts', 'pass', 'every required workspace artifact is present')
    : result(
        'workspace-artifacts',
        'blocked',
        `gap, missing from the workspace plan: ${missing.join(', ')} (record it in the summary; do not recreate it here)`,
      );
}

// Exit 1 on a failure. Exit 2 when a gate is blocked or when the tests were not run. Otherwise 0.
export function exitCode(results) {
  if (results.some((item) => item.status === 'fail')) return 1;
  if (results.some((item) => item.status === 'blocked')) return 2;
  if (results.some((item) => item.id === 'tests' && item.status === 'not_run')) return 2;
  return 0;
}

// Never says the freeze is ready while the tests were not run or a gate is blocked.
export function verdict(results) {
  const code = exitCode(results);
  if (code === 1) return 'NOT READY: fix the failures';
  const notes = [];
  if (results.some((item) => item.status === 'blocked')) {
    notes.push('BLOCKED: the freeze stops here until the blocked items are resolved');
  }
  if (results.some((item) => item.id === 'tests' && item.status === 'not_run')) {
    notes.push('tests NOT RUN: the freeze is not confirmed until the tests have run');
  }
  return notes.length > 0 ? notes.join('; ') : 'READY TO FREEZE (read the warnings and the not-run items)';
}

function run(id, command, args, cwd) {
  const outcome = spawnSync(command, args, { cwd, encoding: 'utf8' });
  if (outcome.error) return result(id, 'fail', `could not run: ${outcome.error.message}`);
  const text = `${outcome.stdout ?? ''}${outcome.stderr ?? ''}`.trim().split('\n').slice(-3).join(' | ');
  if (/not run:/.test(outcome.stdout ?? '')) return result(id, outcome.status === 0 ? 'not_run' : 'fail', text);
  return result(id, outcome.status === 0 ? 'pass' : 'fail', text);
}

const flagValue = (argv, name) => {
  const at = argv.indexOf(name);
  return at >= 0 ? argv[at + 1] : undefined;
};

export function main(argv) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(flagValue(argv, '--repos') ?? path.join(here, '..'));
  const release = flagValue(argv, '--release');
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const gates = readJson(path.join(here, '../freeze/owner-gates.json'));
  const results = [];

  if (!fs.existsSync(path.join(root, '.git'))) {
    results.push(result('repository', 'fail', `${root} is not a git repository`));
    return finish(argv, results);
  }

  const contracts = path.join(root, 'packages/contracts');
  const sdk = path.join(root, 'packages/plugin-sdk');
  const runtime = path.join(root, 'packages/runtime');
  const cli = path.join(root, 'packages/cli');
  const template = path.join(root, 'templates/plugin-template');
  results.push(run('contract-files-listed', 'node', ['tools/surface-files.mjs', '--check', '--root', '.'], contracts));
  results.push(run('sdk-surface-current', 'node', ['tools/surface-sync.mjs', '--check'], sdk));
  results.push(
    run(
      'no-breaking-change-since-release',
      'node',
      ['tools/surface-diff.mjs', '--root', '.', '--base', 'auto'],
      contracts,
    ),
  );
  const slotNames = readJson(path.join(contracts, 'slots.json')).slots.map((slot) => slot.name);
  const suiteDir = path.join(sdk, 'slot-suites');
  results.push(
    checkSuites(
      slotNames,
      fs.existsSync(suiteDir) ? fs.readdirSync(suiteDir).filter((file) => file.endsWith('.suite.mjs')) : [],
    ),
  );
  results.push(run('slot-shapes-sync', 'node', ['tools/slot-shapes-sync.mjs', '--check'], contracts));
  results.push(run('slot-suites-generator', 'node', ['tools/gen-slot-suites.mjs', '--check'], sdk));
  results.push(run('brand-check', 'node', ['scripts/brand-check.mjs', '--root', '.'], root));
  results.push(run('plan-ids', 'node', ['scripts/no-plan-ids.mjs', '--root', '.'], root));
  if (argv.includes('--skip-tests')) {
    results.push(result('tests', 'not_run', 'skipped by --skip-tests'));
    results.push(result('runtime-checks', 'not_run', 'skipped by --skip-tests'));
    results.push(result('conformance-both-hosts', 'not_run', 'skipped by --skip-tests'));
  } else {
    results.push(run('tests-contracts', 'npm', ['run', 'test', '-w', '@stallforge/contracts'], root));
    results.push(run('tests-plugin-sdk', 'npm', ['run', 'test', '-w', '@stallforge/plugin-sdk'], root));
    results.push(run('tests-runtime', 'npm', ['run', 'test', '-w', '@stallforge/runtime'], root));
    results.push(run('tests-cli', 'npm', ['run', 'test', '-w', '@stallforge/cli'], root));
    results.push(run('tests-plugin-template', 'npm', ['run', 'test', '-w', '@stallforge/plugin-template'], root));
    results.push(
      run('tests-freeze', 'node', ['--test', 'test/freeze-check.test.mjs', 'test/slot-shape-report.test.mjs'], root),
    );
    results.push(run('runtime-checks', 'npm', ['run', 'check:all', '-w', '@stallforge/runtime'], root));
    results.push(run('conformance-both-hosts', 'node', ['--test', 'test/conformance.test.mjs'], runtime));
  }

  const shapeRan = spawnSync(
    'node',
    [path.join(here, 'slot-shape-report.mjs'), '--sdk', sdk, '--contracts', contracts],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (shapeRan.error) {
    results.push(result('no-shape-pending', 'fail', `could not run: ${shapeRan.error.message}`));
  } else {
    let shapeReport = { slots: [] };
    try {
      shapeReport = JSON.parse(shapeRan.stdout ?? '{}');
    } catch {
      results.push(result('no-shape-pending', 'fail', 'slot-shape-report did not print JSON'));
      shapeReport = null;
    }
    if (shapeReport !== null) results.push(checkNoShapePending(shapeReport, slotNames));
  }

  const contractsPkg = readJson(path.join(contracts, 'package.json'));
  const sdkPkg = readJson(path.join(sdk, 'package.json'));
  const cliPkg = readJson(path.join(cli, 'package.json'));
  const templatePkg = readJson(path.join(template, 'package.json'));
  const packages = [contractsPkg, sdkPkg, cliPkg];
  const surface = readJson(path.join(contracts, 'public-surface.json'));
  results.push(
    checkLockstep({
      contracts: contractsPkg.version,
      'plugin-sdk': sdkPkg.version,
      'public-surface': surface.version,
    }),
  );
  // Changesets are independent: platform packages share a version; tools packages do not lock to each other.
  // plugin-template is not published, so it is not part of a release group here.
  results.push(
    checkLockstepGroups([
      { repo: 'contracts', group: 'platform', version: contractsPkg.version },
      { repo: 'plugin-sdk', group: 'platform', version: sdkPkg.version },
      { repo: 'public-surface', group: 'platform', version: surface.version },
      { repo: 'cli', group: 'tools', version: cliPkg.version },
    ]),
  );

  const ciPath = path.join(root, '.github/workflows/ci.yml');
  results.push(
    checkCiMatrix({
      root: fs.existsSync(ciPath) ? fs.readFileSync(ciPath, 'utf8') : null,
    }),
  );

  const linkPackages = [contractsPkg, sdkPkg, cliPkg, templatePkg].map((pkg) => ({
    name: pkg.name,
    private: pkg.private === true,
    links: findFileLinks(pkg).map((item) => item.spec),
  }));
  results.push(checkLinksPinned(linkPackages, release));

  const name = checkNameGate(gates);
  results.push(name);
  results.push(checkPrivate(packages, name.status));
  results.push(checkMoneyGate(gates, fs.readFileSync(path.join(contracts, 'specs/money.md'), 'utf8'), release));
  results.push(checkOwnerActions(gates));
  results.push(checkPhaseOwnerActions(gates));
  results.push(checkPostgresReleaseOwnerActions(gates));
  results.push(checkSecondVendor(gates));

  const pinFile = path.join(runtime, 'image-plugins.json');
  const pluginRoot = path.join(root, 'plugins/database-postgres');
  let printedHash = null;
  const hashTool = path.join(pluginRoot, 'tools/print-hash.mjs');
  if (fs.existsSync(hashTool)) {
    const hashed = spawnSync(process.execPath, [hashTool], { cwd: pluginRoot, encoding: 'utf8' });
    if (hashed.status === 0) printedHash = parsePrintedHash(hashed.stdout);
  }
  results.push(checkPluginPin({ pinFile, printedHash }));

  if (!argv.includes('--skip-tests')) {
    const runtimeScripts = [
      run('check-all', 'npm', ['run', 'check:all', '-w', '@stallforge/runtime'], root),
      run('check-n1', 'npm', ['run', 'check:n1', '-w', '@stallforge/runtime'], root),
    ];
    if (process.env.PG_TEST_URL && process.env.PG_PLUGIN_BUNDLE) {
      runtimeScripts.push(run('test-pg', 'npm', ['run', 'test:pg', '-w', '@stallforge/runtime'], root));
    } else {
      runtimeScripts.push(result('test-pg', 'not_run', 'not run: PG_TEST_URL or PG_PLUGIN_BUNDLE missing'));
    }
    results.push(checkPostgresRuntimeScripts(runtimeScripts));
  } else {
    results.push(result('postgres-runtime', 'not_run', 'skipped by --skip-tests'));
  }

  results.push(checkWorkspaceArtifacts([]));
  return finish(argv, results);
}

function finish(argv, results) {
  const code = exitCode(results);
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ exit_code: code, results }, null, 2));
  } else {
    for (const item of results) console.log(`${item.status.toUpperCase().padEnd(8)} ${item.id}: ${item.message}`);
    console.log(verdict(results));
  }
  return code;
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
