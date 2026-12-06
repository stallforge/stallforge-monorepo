import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildGateSteps,
  classifyStepResult,
  formatGateSummary,
  HOSTED_ONLY_STEPS,
  runPhaseGate,
  validateStepScripts,
} from './phase-gate.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT_PKG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

test('classifyStepResult maps 0 to PASS, 2 / ENOENT / hostedOnly to NOT RUN, and any error or signal to FAIL', () => {
  assert.equal(classifyStepResult({ hostedOnly: true, reason: 'hosted-only step' }).status, 'NOT RUN');

  const ok = classifyStepResult({ status: 0, stdout: '', stderr: '' });
  assert.equal(ok.status, 'PASS');

  const missing = classifyStepResult({ error: Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }) });
  assert.equal(missing.status, 'NOT RUN');
  assert.match(missing.reason, /ENOENT|missing/i);

  const exitTwo = classifyStepResult({
    status: 2,
    stdout: 'NOT RUN  actionlint (not installed)\nNOT RUN  zizmor (not installed)\n',
    stderr: '',
  });
  assert.equal(exitTwo.status, 'NOT RUN');
  assert.match(exitTwo.reason, /actionlint \(not installed\)/);
  assert.match(exitTwo.reason, /zizmor \(not installed\)/);

  const exitTwoEmpty = classifyStepResult({ status: 2, stdout: '', stderr: '' });
  assert.equal(exitTwoEmpty.status, 'NOT RUN');
  assert.ok(exitTwoEmpty.reason.length > 0);

  assert.equal(classifyStepResult({ status: 1, stdout: '', stderr: 'failed' }).status, 'FAIL');
  assert.equal(classifyStepResult({ status: 3, stdout: '', stderr: '' }).status, 'FAIL');
  assert.equal(classifyStepResult({ status: null, signal: 'SIGTERM', stdout: '', stderr: '' }).status, 'FAIL');
  assert.equal(classifyStepResult({ status: 0, signal: 'SIGKILL', stdout: '', stderr: '' }).status, 'FAIL');
  assert.equal(
    classifyStepResult({ error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), status: null }).status,
    'FAIL',
  );
});

test('every npm script referenced by buildGateSteps exists in root package.json', () => {
  const steps = buildGateSteps(ROOT_PKG);
  assert.doesNotThrow(() => validateStepScripts(steps, ROOT_PKG));

  const npmSteps = steps.filter((step) => !step.hostedOnly && step.script);
  assert.equal(npmSteps.length, 9);
  for (const step of npmSteps) {
    assert.equal(typeof ROOT_PKG.scripts?.[step.script], 'string', `missing root script ${step.script}`);
  }

  assert.throws(
    () => validateStepScripts(steps, { scripts: { ...ROOT_PKG.scripts, 'alpha:check': undefined } }),
    /alpha:check/,
  );
});

test('steps execute in the specified order with positive timeouts and never execute hosted-only items', () => {
  const steps = buildGateSteps(ROOT_PKG);
  /** @type {Array<{ name: string, command: string, args: string[], timeoutMs: number }>} */
  const executed = [];

  const outcome = runPhaseGate({
    steps,
    packageJson: ROOT_PKG,
    now: (() => {
      let tick = 1000;
      return () => {
        tick += 250;
        return tick;
      };
    })(),
    runner: (step) => {
      executed.push({ name: step.name, command: step.command, args: step.args, timeoutMs: step.timeoutMs });
      return { status: 0, stdout: 'ok', stderr: '' };
    },
  });

  assert.deepEqual(
    executed.map((entry) => entry.name),
    [
      'ci:local',
      'test:two-tenant',
      'test:races',
      'slot-coverage:check',
      'publish:check',
      'workflows:lint',
      'docs:check',
      'plan-ids:check',
      'brand:check',
      'alpha:check',
    ],
  );

  for (const entry of executed) {
    assert.ok(Number.isFinite(entry.timeoutMs) && entry.timeoutMs > 0, `${entry.name} needs a positive timeout`);
  }

  assert.equal(executed[0].command, 'bash');
  assert.deepEqual(executed[0].args, ['scripts/ci-local.sh']);

  const hostedNames = HOSTED_ONLY_STEPS.map((step) => step.name);
  assert.deepEqual(hostedNames, ['release workflow run', 'Pages publish', 'live Razorpay run']);
  for (const hosted of hostedNames) {
    assert.ok(!executed.some((entry) => entry.name === hosted), `${hosted} must never execute`);
    const row = outcome.results.find((entry) => entry.name === hosted);
    assert.equal(row?.status, 'NOT RUN');
    assert.ok((row?.reason ?? '').length > 0);
  }
});

test('runPhaseGate continues after FAIL, exits 1 on FAIL, 3 on NOT RUN without FAIL, and 0 when all PASS', () => {
  const localSteps = buildGateSteps(ROOT_PKG).filter((step) => !step.hostedOnly);

  const allPass = runPhaseGate({
    steps: localSteps,
    packageJson: ROOT_PKG,
    runner: () => ({ status: 0, stdout: '', stderr: '' }),
  });
  assert.equal(allPass.exitCode, 0);
  assert.deepEqual(allPass.counts, { pass: 10, fail: 0, notRun: 0 });

  const withHosted = runPhaseGate({
    steps: buildGateSteps(ROOT_PKG),
    packageJson: ROOT_PKG,
    runner: () => ({ status: 0, stdout: '', stderr: '' }),
  });
  assert.equal(withHosted.exitCode, 3);
  assert.deepEqual(withHosted.counts, { pass: 10, fail: 0, notRun: 3 });

  /** @type {string[]} */
  const seen = [];
  const withFailure = runPhaseGate({
    steps: buildGateSteps(ROOT_PKG),
    packageJson: ROOT_PKG,
    runner: (step) => {
      seen.push(step.name);
      if (step.name === 'test:two-tenant') return { status: 1, stdout: '', stderr: 'two-tenant failed' };
      if (step.name === 'workflows:lint') {
        return { status: 2, stdout: '', stderr: 'NOT RUN actionlint: not installed\n' };
      }
      if (step.name === 'docs:check') return { status: null, signal: 'SIGTERM', stdout: '', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
  });

  assert.equal(seen.length, 10, 'gate must keep running remaining steps after FAIL');
  assert.equal(seen.at(-1), 'alpha:check');
  assert.equal(withFailure.exitCode, 1);
  assert.deepEqual(withFailure.counts, { pass: 7, fail: 2, notRun: 4 });
});

test('formatGateSummary prints one line per step with seconds and reason on NOT RUN, plus totals line', () => {
  const outcome = runPhaseGate({
    steps: buildGateSteps(ROOT_PKG),
    packageJson: ROOT_PKG,
    runner: (step) => {
      if (step.name === 'ci:local') return { status: 2, stdout: 'NOT RUN  act (not installed)\n', stderr: '' };
      if (step.name === 'brand:check') return { status: 1, stdout: '', stderr: 'brand leak' };
      return { status: 0, stdout: '', stderr: '' };
    },
  });

  const lines = formatGateSummary(outcome);
  assert.equal(lines.length, outcome.results.length + 1);
  const ciLine = lines.find((line) => line.startsWith('ci:local'));
  assert.ok(ciLine && /NOT RUN/.test(ciLine) && /\d+\.\ds/.test(ciLine) && /act \(not installed\)/.test(ciLine));

  const brandLine = lines.find((line) => line.startsWith('brand:check'));
  assert.ok(brandLine && /FAIL/.test(brandLine) && /\d+\.\ds/.test(brandLine));

  assert.equal(lines.at(-1), 'PASS 8, FAIL 1, NOT RUN 4');
});

test('safety: gate source and package scripts never run push, hook skips, or publishing', () => {
  assert.equal(ROOT_PKG.scripts?.['phase:gate'], 'node scripts/phase-gate.mjs');
  assert.ok(!String(ROOT_PKG.scripts?.['ci:local'] ?? '').includes('phase:gate'));

  const allowedLiterals = [
    "'publish:check'",
    ...HOSTED_ONLY_STEPS.flatMap((step) => [
      JSON.stringify(step.name),
      `'${step.name}'`,
      JSON.stringify(step.reason),
      `'${step.reason}'`,
    ]),
  ];

  for (const relPath of ['scripts/phase-gate.mjs', 'scripts/lib/phase-gate.mjs']) {
    let source = readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
    for (const literal of allowedLiterals) {
      source = source.split(literal).join('""');
    }
    assert.ok(!/\bpush\b/i.test(source), `${relPath} must not contain push outside hosted reason strings`);
    assert.ok(!/--no-verify/.test(source), `${relPath} must not contain --no-verify`);
    assert.ok(!/\bpublish\b/i.test(source), `${relPath} must not contain publish outside hosted/check literals`);
    assert.ok(!/docs:deploy/.test(source), `${relPath} must not reference docs:deploy`);
  }
});
