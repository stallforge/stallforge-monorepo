// Guards the browser test tooling: development-only, exactly pinned, never in a production closure, and the helpers behave.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { describeFindings, splitFindings, totals } from './browser/harness.ts';
import { buildMatrix, CONFIGS, pageSamples, RULE_EXCEPTIONS, toSamples } from './browser/pages.ts';
import { decideExit, EXIT, findChromium, notRunLines } from './browser/start-stack.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const monorepoRoot = join(here, '../../..');
const TOOLING = ['@playwright/test', 'playwright', 'axe-core', '@axe-core/playwright'];
const PRODUCTION_KEYS = ['dependencies', 'optionalDependencies', 'peerDependencies'];
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function workspaceManifests(root) {
  const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const found = [];
  for (const pattern of rootManifest.workspaces ?? []) {
    if (!pattern.endsWith('/*')) continue;
    const base = join(root, pattern.slice(0, -2));
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      const file = join(base, entry.name, 'package.json');
      try {
        found.push({ dir: entry.name, manifest: JSON.parse(readFileSync(file, 'utf8')) });
      } catch {
        /* not a package */
      }
    }
  }
  return found;
}

/** Pure over a folder: returns every way the tooling rule is broken. */
export function toolingProblems(root) {
  const problems = [];
  for (const { dir, manifest } of workspaceManifests(root)) {
    for (const key of PRODUCTION_KEYS) {
      for (const name of TOOLING) {
        if (manifest[key]?.[name] !== undefined) problems.push(`${dir}: ${name} is listed in ${key}`);
      }
    }
    if (dir !== 'admin') {
      for (const name of TOOLING) {
        if (manifest.devDependencies?.[name] !== undefined)
          problems.push(`${dir}: ${name} is a devDependency outside the admin package`);
      }
    }
  }
  const admin = workspaceManifests(root).find((w) => w.dir === 'admin')?.manifest;
  for (const name of TOOLING) {
    const spec = admin?.devDependencies?.[name];
    if (spec === undefined) problems.push(`admin: ${name} is missing from devDependencies`);
    else if (!EXACT.test(spec)) problems.push(`admin: ${name} is "${spec}", not an exact version`);
  }
  try {
    const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
    const inProduction = (name) =>
      workspaceManifests(root).some(({ manifest }) =>
        PRODUCTION_KEYS.some((key) => manifest[key]?.[name] !== undefined),
      );
    for (const [path, entry] of Object.entries(lock.packages ?? {})) {
      const name = path.replace(/^.*node_modules\//, '');
      if (!(TOOLING.includes(name) || name === 'playwright-core')) continue;
      // Optional peers of other workspace packages (for example Next.js) leave the
      // lockfile `dev` flag unset even when every direct listing is development-only.
      // Fail when a workspace production key lists the package, or when the lockfile
      // marks it as not development.
      if (inProduction(name) || entry.dev === false) {
        problems.push(`lockfile: ${path} is not marked dev`);
      }
    }
  } catch {
    problems.push('lockfile: package-lock.json cannot be read');
  }
  return problems;
}

test('the four browser packages are exact development dependencies of the admin package only [HEAD=absent; EXPECT=4 of 4]', () => {
  assert.deepEqual(toolingProblems(monorepoRoot), []);
});

test('the checker catches a production listing, a range, a stray devDependency and an unmarked lock entry', () => {
  const root = mkdtempSync(join(tmpdir(), 'tooling-'));
  const write = (rel, value) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), JSON.stringify(value));
  };
  write('package.json', { workspaces: ['packages/*'] });
  write('packages/admin/package.json', {
    devDependencies: { '@playwright/test': '^1.0.0', playwright: '1.0.0', 'axe-core': '1.0.0' },
  });
  write('packages/runtime/package.json', {
    dependencies: { playwright: '1.0.0' },
    devDependencies: { 'axe-core': '1.0.0' },
  });
  write('package-lock.json', { packages: { 'node_modules/playwright': { version: '1.0.0' } } });
  const problems = toolingProblems(root);
  assert.ok(problems.includes('admin: @playwright/test is "^1.0.0", not an exact version'));
  assert.ok(problems.includes('admin: @axe-core/playwright is missing from devDependencies'));
  assert.ok(problems.includes('runtime: playwright is listed in dependencies'));
  assert.ok(problems.includes('runtime: axe-core is a devDependency outside the admin package'));
  assert.ok(problems.includes('lockfile: node_modules/playwright is not marked dev'));
});

test('the rule exception list has at most 3 entries and every entry has a page, a rule and a reason', () => {
  assert.ok(RULE_EXCEPTIONS.length <= 3);
  for (const entry of RULE_EXCEPTIONS) {
    assert.ok(
      entry.page && entry.rule && entry.reason.trim().length >= 20,
      `exception ${JSON.stringify(entry)} needs a reason`,
    );
  }
});

test('every registered page has a sample route', async () => {
  const { missing } = await pageSamples();
  assert.deepEqual(missing, []);
});

test('the matrix has at least 5 combinations per page, with no duplicates', () => {
  const samples = [
    { id: 'a', route: '/a', sample: '/a', states: ['loaded', 'empty'], permission: null },
    { id: 'b', route: '/b', sample: '/b', states: ['loaded'], permission: null },
  ];
  const matrix = buildMatrix(samples);
  assert.equal(matrix.length, 3 * CONFIGS.length);
  assert.ok(matrix.length >= 5 * samples.length);
  assert.equal(new Set(matrix.map((e) => `${e.page}/${e.state}/${e.config}`)).size, matrix.length);
});

test('a page with a parameter and no sample route is reported, and read-only accounts get the forbidden state', () => {
  const { samples, missing } = toSamples([
    { id: 'orphan', route: '/x/:y' },
    { id: 'roles', route: '/platform/roles', permission: 'role:write' },
    { id: 'audit', route: '/platform/audit', permission: 'audit:read' },
  ]);
  assert.deepEqual(missing, ['orphan']);
  assert.ok(samples.find((s) => s.id === 'roles').states.includes('forbidden'));
  assert.ok(!samples.find((s) => s.id === 'audit').states.includes('forbidden'));
});

test('findings split by impact, exceptions need a reason and stay in the report', () => {
  const v = (id, impact) => ({ id, impact, help: id, nodes: [{ target: ['#a'] }] });
  const split = splitFindings(
    [v('a', 'critical'), v('b', 'serious'), v('c', 'moderate'), v('d', 'minor'), v('e', 'serious')],
    'home',
    [
      { page: 'home', rule: 'e', reason: 'a written reason' },
      { page: 'home', rule: 'c', reason: ' ' },
    ],
  );
  assert.deepEqual(
    split.blocking.map((f) => f.rule),
    ['a', 'b'],
  );
  assert.deepEqual(
    split.report.map((f) => f.rule),
    ['c', 'd'],
  );
  assert.deepEqual(
    split.excepted.map((f) => f.rule),
    ['e'],
  );
  assert.match(describeFindings(split.blocking), /critical a \(1 node, first #a\): a/);
  assert.equal(
    splitFindings([v('e', 'serious')], 'other', [{ page: 'home', rule: 'e', reason: 'r' }]).blocking.length,
    1,
  );
  const line = (state, n) => ({
    page: 'x',
    state,
    config: 'c',
    blocking: 0,
    report: n,
    excepted: 0,
    impacts: { minor: n },
  });
  assert.deepEqual(totals([line('loaded', 1), line('empty', 2)]), {
    scans: 2,
    pages: 1,
    blocking: 0,
    impacts: { minor: 3 },
  });
});

test('a run with no browser prints NOT RUN per spec and exits 3, unless the local flag is set', async () => {
  assert.equal(decideExit({ browserFound: false, playwrightCode: null, allowNotRun: false }), EXIT.notRun);
  assert.equal(EXIT.notRun, 3);
  assert.equal(decideExit({ browserFound: false, playwrightCode: null, allowNotRun: true }), EXIT.pass);
  assert.equal(decideExit({ browserFound: true, playwrightCode: 1, allowNotRun: true }), EXIT.failed);
  assert.deepEqual(notRunLines(['b.spec.ts', 'a.spec.ts', 'harness.ts'], 'why'), [
    'NOT RUN a.spec.ts: why',
    'NOT RUN b.spec.ts: why',
  ]);
  const found = join(tmpdir(), 'a-browser-binary-for-the-test');
  writeFileSync(found, '');
  assert.equal(await findChromium({ PLAYWRIGHT_CHROMIUM_PATH: found }), found);
});
