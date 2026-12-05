import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkCiMatrix,
  checkLinksPinned,
  checkLockstep,
  checkLockstepGroups,
  checkMoneyGate,
  checkNameGate,
  checkNoShapePending,
  checkOwnerActions,
  checkPhaseOwnerActions,
  checkPluginPin,
  checkPostgresReleaseOwnerActions,
  checkPostgresRuntimeScripts,
  checkPrivate,
  checkSecondVendor,
  checkSuites,
  checkWorkspaceArtifacts,
  exitCode,
  findFileLinks,
  PHASE_NODES,
  PHASE_OWNER_ACTIONS,
  POSTGRES_RELEASE_OWNER_ACTIONS,
  result,
  verdict,
  WORKSPACE_ARTIFACTS,
  WORKSPACE_FILE,
} from '../scripts/freeze-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const provisionalSpec = '# Money\n\n**Status: provisional.** text\n';
const finalSpec = '# Money\n\nStatus: accepted.\n';
const ten = ['v01', 'v05', 'v10', 'v15', 'v20', 'v25', 'v30', 'v40', 'v50', 'v60'];

test('name gate: blocked by default, passes with the npm scope registered or with a complete waiver', () => {
  assert.equal(checkNameGate({ name: { npm_scope_registered: false, owner_waiver: null } }).status, 'blocked');
  assert.equal(checkNameGate({ name: { npm_scope_registered: true, owner_waiver: null } }).status, 'pass');
  assert.equal(
    checkNameGate({ name: { npm_scope_registered: 'yes', owner_waiver: null } }).status,
    'blocked',
    'only true counts',
  );
  const waiver = { by: 'Owner Person', date: '2026-12-31', reason: 'the name is final enough to freeze' };
  assert.equal(checkNameGate({ name: { owner_waiver: waiver } }).status, 'pass');
  for (const key of ['by', 'date', 'reason']) {
    assert.equal(checkNameGate({ name: { owner_waiver: { ...waiver, [key]: '  ' } } }).status, 'blocked', key);
    assert.equal(checkNameGate({ name: { owner_waiver: { ...waiver, [key]: undefined } } }).status, 'blocked', key);
  }
  assert.equal(checkNameGate({}).status, 'blocked');
  assert.equal(checkNameGate(undefined).status, 'blocked');
});

test('money gate: a warning while provisional, a failure for a 1.0 release, a pass with a full record', () => {
  const open = { money_spot_check: { done: false, by: null, date: null, vectors_checked: [] } };
  assert.equal(checkMoneyGate(open, provisionalSpec, undefined).status, 'warn');
  assert.equal(checkMoneyGate(open, provisionalSpec, '0.9.0').status, 'warn');
  assert.equal(checkMoneyGate(open, provisionalSpec, '1.0.0').status, 'fail');
  assert.equal(checkMoneyGate(open, provisionalSpec, '2.3.1').status, 'fail');
  assert.equal(checkMoneyGate(open, finalSpec, undefined).status, 'fail', 'not provisional but nothing recorded');
  const done = { money_spot_check: { done: true, by: 'Owner Person', date: '2026-12-31', vectors_checked: ten } };
  assert.equal(checkMoneyGate(done, provisionalSpec, '1.0.0').status, 'pass');
  assert.equal(checkMoneyGate(done, finalSpec, '1.0.0').status, 'pass');
});

test('money gate: an incomplete record does not count', () => {
  const base = { done: true, by: 'Owner Person', date: '2026-12-31', vectors_checked: ten };
  for (const broken of [
    { by: '' },
    { date: null },
    { vectors_checked: ten.slice(0, 9) },
    { vectors_checked: Array(12).fill('v01') },
    { vectors_checked: 'all' },
  ]) {
    assert.equal(
      checkMoneyGate({ money_spot_check: { ...base, ...broken } }, provisionalSpec, '1.0.0').status,
      'fail',
      JSON.stringify(broken),
    );
  }
});

test('private packages: allowed to be public only after the name gate passed', () => {
  const closed = [
    { name: 'a', private: true },
    { name: 'b', private: true },
  ];
  const open = [{ name: 'a', private: true }, { name: 'b', private: false }, { name: 'c' }];
  assert.equal(checkPrivate(closed, 'blocked').status, 'pass');
  const bad = checkPrivate(open, 'blocked');
  assert.equal(bad.status, 'fail');
  assert.match(bad.message, /b, c/);
  assert.equal(checkPrivate(open, 'pass').status, 'pass');
});

test('lockstep versions must be equal everywhere', () => {
  assert.equal(checkLockstep({ contracts: '0.1.0', 'plugin-sdk': '0.1.0', 'public-surface': '0.1.0' }).status, 'pass');
  assert.equal(checkLockstep({ contracts: '0.1.0', 'plugin-sdk': '0.1.1', 'public-surface': '0.1.0' }).status, 'fail');
});

test('suites: one file per slot, nothing missing and nothing extra', () => {
  assert.equal(checkSuites(['a', 'b'], ['a.suite.mjs', 'b.suite.mjs']).status, 'pass');
  const missing = checkSuites(['a', 'b'], ['a.suite.mjs']);
  assert.equal(missing.status, 'fail');
  assert.match(missing.message, /b\.suite\.mjs/);
  const extra = checkSuites(['a'], ['a.suite.mjs', 'z.suite.mjs']);
  assert.equal(extra.status, 'fail');
  assert.match(extra.message, /z\.suite\.mjs/);
});

test('owner actions are only ever a warning', () => {
  assert.equal(
    checkOwnerActions({ owner_actions: { first_push_confirmed: false, main_protected: true } }).status,
    'warn',
  );
  assert.match(checkOwnerActions({ owner_actions: { first_push_confirmed: false } }).message, /first_push_confirmed/);
  assert.equal(checkOwnerActions({ owner_actions: { a: true } }).status, 'pass');
});

test('exit code: a failure wins over a block, a block wins over warnings, warnings and other not-run items exit 0', () => {
  const pass = result('a', 'pass', '');
  assert.equal(exitCode([pass, result('b', 'warn', ''), result('c', 'not_run', '')]), 0);
  assert.equal(exitCode([pass, result('b', 'blocked', '')]), 2);
  assert.equal(exitCode([result('b', 'blocked', ''), result('c', 'fail', '')]), 1);
  assert.equal(exitCode([]), 0);
});

test('exit code: skipped tests give 2 and the verdict never says ready', () => {
  const pass = result('a', 'pass', '');
  const skipped = [pass, result('tests', 'not_run', 'skipped by --skip-tests')];
  assert.equal(exitCode(skipped), 2);
  assert.match(verdict(skipped), /tests NOT RUN/);
  assert.equal(/READY TO FREEZE/.test(verdict(skipped)), false);
  assert.equal(exitCode([...skipped, result('b', 'fail', '')]), 1);
  assert.match(verdict([pass, result('tests', 'pass', '')]), /READY TO FREEZE/);
  assert.match(verdict([...skipped, result('n', 'blocked', '')]), /BLOCKED.*tests NOT RUN/);
});

test('gate: workspace-plan artifacts are dropped in the monorepo and an empty gap list passes', () => {
  assert.equal(checkWorkspaceArtifacts([]).status, 'pass');
  const gap = checkWorkspaceArtifacts(['scripts/release.mjs']);
  assert.equal(gap.status, 'blocked');
  assert.match(gap.message, /scripts\/release\.mjs/);
  assert.equal(exitCode([result('name-gate', 'pass', ''), gap]), 2);
  assert.equal(WORKSPACE_FILE, null);
  assert.deepEqual(WORKSPACE_ARTIFACTS, []);
});

test('the shipped gate file has the expected shape and is valid JSON', () => {
  const gates = JSON.parse(fs.readFileSync(path.join(here, '../freeze/owner-gates.json'), 'utf8'));
  assert.equal(gates.format, 1);
  assert.equal(typeof gates.name.npm_scope_registered, 'boolean');
  assert.equal('domain_registered' in gates.name, false);
  assert.ok(gates.name.owner_waiver === null || typeof gates.name.owner_waiver === 'object');
  assert.equal(typeof gates.money_spot_check.done, 'boolean');
  assert.ok(Array.isArray(gates.money_spot_check.vectors_checked));
  for (const key of [
    'github_repositories_created',
    'first_push_confirmed',
    'main_protected',
    'signing_key_registered',
    'cross_repo_token_set',
    'trusted_publishing_configured',
  ]) {
    assert.equal(typeof gates.owner_actions[key], 'boolean', key);
  }
});

test('the owner-actions list names every owner step, including the first push and the first GitHub repository', () => {
  const text = fs.readFileSync(path.join(here, '../freeze/OWNER-ACTIONS.md'), 'utf8');
  for (const needle of [
    'npm scope',
    'trademark',
    'first push',
    'GitHub repository',
    'main',
    'signing key',
    'trusted publishing',
    'spot-check',
    'owner-gates.json',
    'package list',
    'RELEASE_ENABLED',
    'dry-run',
    'Steps added by the PostgreSQL release',
    'second_vendor_result',
    'second_vendor_waiver',
    'rls_default_decided',
    'image-plugins.json',
    'database-postgres stays private',
  ]) {
    assert.ok(text.toLowerCase().includes(needle.toLowerCase()), needle);
  }
});

test('lockstep groups pass for consistent groups and fail when a member differs', () => {
  const ok = [
    { repo: 'contracts', group: 'platform', version: '0.4.0' },
    { repo: 'plugin-sdk', group: 'platform', version: '0.4.0' },
    { repo: 'cli', group: 'tools', version: '0.2.0' },
  ];
  assert.equal(checkLockstepGroups(ok).status, 'pass');
  const bad = [...ok, { repo: 'public-surface', group: 'platform', version: '0.3.0' }];
  assert.equal(checkLockstepGroups(bad).status, 'fail');
});

test('no-shape-pending passes for a full report and fails for pending, failing or missing slots', () => {
  const expected = ['a', 'b'];
  const full = {
    slots: [
      { slot: 'a', ok: true, pending: false, failed: [] },
      { slot: 'b', ok: true, pending: false, failed: [] },
    ],
  };
  assert.equal(checkNoShapePending(full, expected).status, 'pass');
  assert.equal(
    checkNoShapePending(
      {
        slots: [
          { slot: 'a', ok: true, pending: true, failed: [] },
          { slot: 'b', ok: true, pending: false, failed: [] },
        ],
      },
      expected,
    ).status,
    'fail',
  );
  assert.equal(
    checkNoShapePending(
      {
        slots: [
          { slot: 'a', ok: false, pending: false, failed: ['call'] },
          { slot: 'b', ok: true, pending: false, failed: [] },
        ],
      },
      expected,
    ).status,
    'fail',
  );
  assert.equal(
    checkNoShapePending({ slots: [{ slot: 'a', ok: true, pending: false, failed: [] }] }, expected).status,
    'fail',
  );
});

test('ci-matrix requires both Node versions and a version assert, and refuses continue-on-error', () => {
  const good = `node: ["${PHASE_NODES[0]}", "${PHASE_NODES[1]}"]\nEXPECTED\nprocess.versions.node`;
  assert.equal(checkCiMatrix({ root: good }).status, 'pass');
  assert.equal(checkCiMatrix({ root: null }).status, 'fail');
  assert.equal(checkCiMatrix({ root: `node: ["${PHASE_NODES[0]}"]\nEXPECTED\nprocess.versions.node` }).status, 'fail');
  assert.equal(checkCiMatrix({ root: `${good}\ncontinue-on-error` }).status, 'fail');
  assert.equal(checkCiMatrix({ root: `node: ["${PHASE_NODES[0]}", "${PHASE_NODES[1]}"]` }).status, 'fail');
});

test('links-pinned warns without a release and fails with one; findFileLinks sees file specs', () => {
  const pkg = {
    name: '@acme/tool',
    private: false,
    links: findFileLinks({ dependencies: { '@acme/libs': 'file:../libs' } }).map((item) => item.spec),
  };
  assert.deepEqual(pkg.links, ['file:../libs']);
  assert.equal(checkLinksPinned([pkg], undefined).status, 'warn');
  assert.equal(checkLinksPinned([pkg], '0.4.0').status, 'fail');
  assert.equal(
    checkLinksPinned([{ name: '@acme/tool', private: true, links: ['file:../libs'] }], '0.4.0').status,
    'pass',
  );
  assert.equal(checkLinksPinned([{ name: '@acme/tool', private: false, links: [] }], '0.4.0').status, 'pass');
});

test('phase owner actions warn for missing keys and pass when every key is true', () => {
  assert.equal(checkPhaseOwnerActions({}).status, 'warn');
  assert.match(checkPhaseOwnerActions({}).message, new RegExp(PHASE_OWNER_ACTIONS[0]));
  const done = { owner_actions: Object.fromEntries(PHASE_OWNER_ACTIONS.map((key) => [key, true])) };
  assert.equal(checkPhaseOwnerActions(done).status, 'pass');
});

test('second vendor needs a result or a long waiver', () => {
  assert.equal(checkSecondVendor({ owner_actions: {} }).status, 'fail');
  assert.equal(checkSecondVendor({ owner_actions: { second_vendor_result: 'Neon 2026-12-03' } }).status, 'pass');
  assert.equal(
    checkSecondVendor({
      owner_actions: {
        second_vendor_waiver: 'waived because only one managed postgres vendor is available in this milestone',
      },
    }).status,
    'warn',
  );
  assert.equal(checkSecondVendor({ owner_actions: { second_vendor_waiver: 'too short' } }).status, 'fail');
});

test('plugin pin compares the printed hash to the image pin file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-'));
  const pinFile = path.join(dir, 'image-plugins.json');
  const hash = 'a'.repeat(64);
  fs.writeFileSync(pinFile, JSON.stringify({ format: 1, plugins: [{ name: 'database-postgres', sha256: hash }] }));
  assert.equal(checkPluginPin({ pinFile, printedHash: hash }).status, 'pass');
  assert.equal(checkPluginPin({ pinFile, printedHash: 'b'.repeat(64) }).status, 'fail');
  assert.equal(checkPluginPin({ pinFile: path.join(dir, 'missing.json'), printedHash: hash }).status, 'fail');
  assert.equal(checkPluginPin({ pinFile, printedHash: null }).status, 'not_run');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('postgres runtime aggregates check scripts', () => {
  assert.equal(
    checkPostgresRuntimeScripts([
      { id: 'check-all', status: 'pass', message: 'ok' },
      { id: 'check-n1', status: 'pass', message: 'ok' },
      { id: 'test-pg', status: 'not_run', message: 'not run' },
    ]).status,
    'warn',
  );
  assert.equal(checkPostgresRuntimeScripts([{ id: 'check-all', status: 'fail', message: 'broken' }]).status, 'fail');
});

test('postgres release owner actions warn until rls and second vendor are recorded', () => {
  assert.equal(checkPostgresReleaseOwnerActions({ owner_actions: {} }).status, 'warn');
  assert.match(checkPostgresReleaseOwnerActions({ owner_actions: {} }).message, /rls_default_decided/);
  assert.match(
    checkPostgresReleaseOwnerActions({ owner_actions: {} }).message,
    /second_vendor_result\|second_vendor_waiver/,
  );
  assert.ok(POSTGRES_RELEASE_OWNER_ACTIONS.includes('rls_default_decided'));
  assert.equal(POSTGRES_RELEASE_OWNER_ACTIONS.includes('database_postgres_first_publish_done'), false);
  const done = {
    owner_actions: {
      rls_default_decided: true,
      second_vendor_waiver: 'waived because only one managed postgres vendor is available in this milestone',
    },
  };
  assert.equal(checkPostgresReleaseOwnerActions(done).status, 'pass');
});
