import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REQUIRED_NPM_STEPS = Object.freeze([
  { script: 'test:two-tenant', timeoutMs: 600_000 },
  { script: 'test:races', timeoutMs: 600_000 },
  { script: 'slot-coverage:check', timeoutMs: 120_000 },
  { script: 'publish:check', timeoutMs: 300_000 },
  { script: 'workflows:lint', timeoutMs: 120_000 },
  { script: 'docs:check', timeoutMs: 120_000 },
  { script: 'plan-ids:check', timeoutMs: 120_000 },
  { script: 'brand:check', timeoutMs: 120_000 },
  { script: 'alpha:check', timeoutMs: 120_000 },
]);

export const HOSTED_ONLY_STEPS = Object.freeze([
  {
    name: 'release workflow run',
    hostedOnly: true,
    timeoutMs: 0,
    reason: 'hosted-only; owner runs the release workflow on GitHub after repository is public',
  },
  {
    name: 'Pages publish',
    hostedOnly: true,
    timeoutMs: 0,
    reason: 'hosted-only; owner builds gh-pages and updates remote once repository is public',
  },
  {
    name: 'live Razorpay run',
    hostedOnly: true,
    timeoutMs: 0,
    reason: 'hosted-only; requires owner test credentials file outside the repository',
  },
]);

/**
 * @typedef {{
 *   name: string,
 *   command?: string,
 *   args?: string[],
 *   script?: string,
 *   timeoutMs: number,
 *   hostedOnly?: boolean,
 *   reason?: string,
 * }} GateStep
 *
 * @typedef {{
 *   status?: number | null,
 *   signal?: NodeJS.Signals | null,
 *   stdout?: string,
 *   stderr?: string,
 *   error?: NodeJS.ErrnoException,
 *   hostedOnly?: boolean,
 *   reason?: string,
 * }} StepRunResult
 *
 * @typedef {{
 *   name: string,
 *   status: 'PASS' | 'FAIL' | 'NOT RUN',
 *   durationMs: number,
 *   reason: string,
 *   output: string,
 * }} StepOutcome
 */

/**
 * @param {Record<string, unknown>} [packageJson]
 * @returns {GateStep[]}
 */
export function buildGateSteps(packageJson) {
  /** @type {GateStep[]} */
  const steps = [
    {
      name: 'ci:local',
      command: 'bash',
      args: ['scripts/ci-local.sh'],
      timeoutMs: 1_800_000,
    },
    ...REQUIRED_NPM_STEPS.map(({ script, timeoutMs }) => ({
      name: script,
      script,
      command: 'npm',
      args: ['run', script],
      timeoutMs,
    })),
    ...HOSTED_ONLY_STEPS.map((step) => ({ ...step })),
  ];

  if (packageJson) {
    validateStepScripts(steps, packageJson);
  }
  return steps;
}

/**
 * @param {GateStep[]} steps
 * @param {{ scripts?: Record<string, unknown> }} packageJson
 */
export function validateStepScripts(steps, packageJson) {
  const scripts = packageJson?.scripts ?? {};
  for (const step of steps) {
    if (step.hostedOnly || !step.script) continue;
    if (typeof scripts[step.script] !== 'string' || scripts[step.script].trim() === '') {
      throw new Error(`missing required root script "${step.script}" in package.json`);
    }
  }
}

/**
 * @param {string} [stdout]
 * @param {string} [stderr]
 * @returns {string}
 */
export function extractNotRunReason(stdout = '', stderr = '') {
  const lines = `${stdout}\n${stderr}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const notRunLines = lines
    .filter((line) => /^NOT RUN\b/i.test(line))
    .map((line) =>
      line
        .replace(/^NOT RUN\s*:?\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean);

  if (notRunLines.length > 0) {
    return notRunLines.join('; ');
  }

  const stderrLine = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  if (stderrLine) return stderrLine.slice(0, 160);

  const stdoutLine = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  if (stdoutLine) return stdoutLine.slice(0, 160);

  return 'exited with status 2';
}

/**
 * @param {StepRunResult} result
 * @returns {{ status: 'PASS' | 'FAIL' | 'NOT RUN', reason: string }}
 */
export function classifyStepResult(result) {
  if (result.hostedOnly) {
    return { status: 'NOT RUN', reason: result.reason || 'hosted-only step' };
  }
  if (result.error) {
    if (result.error.code === 'ENOENT') {
      return { status: 'NOT RUN', reason: result.error.message || 'missing command (ENOENT)' };
    }
    return { status: 'FAIL', reason: result.error.message || String(result.error) };
  }
  if (result.signal !== null && result.signal !== undefined) {
    return { status: 'FAIL', reason: `terminated by signal ${result.signal}` };
  }
  if (result.status === 0) {
    return { status: 'PASS', reason: '' };
  }
  if (result.status === 2) {
    return { status: 'NOT RUN', reason: extractNotRunReason(result.stdout, result.stderr) };
  }
  return { status: 'FAIL', reason: `exited with status ${String(result.status)}` };
}

/**
 * @param {GateStep} step
 * @param {{ cwd: string }} options
 * @returns {StepRunResult}
 */
export function defaultStepRunner(step, { cwd }) {
  if (!step.command) {
    return { error: new Error(`step ${step.name} has no command`) };
  }
  const res = spawnSync(step.command, step.args ?? [], {
    cwd,
    encoding: 'utf8',
    timeout: step.timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

/**
 * @param {{
 *   cwd?: string,
 *   packageJson?: { scripts?: Record<string, unknown> },
 *   steps?: GateStep[],
 *   runner?: (step: GateStep, options: { cwd: string }) => StepRunResult,
 *   now?: () => number,
 *   onStepStart?: (step: GateStep) => void,
 *   onStepFinish?: (outcome: StepOutcome) => void,
 * }} [options]
 * @returns {{
 *   results: StepOutcome[],
 *   counts: { pass: number, fail: number, notRun: number },
 *   exitCode: 0 | 1 | 3,
 * }}
 */
export function runPhaseGate({
  cwd = process.cwd(),
  packageJson,
  steps,
  runner = defaultStepRunner,
  now = () => Date.now(),
  onStepStart,
  onStepFinish,
} = {}) {
  const pkg = packageJson ?? JSON.parse(readFileSync(path.join(cwd, 'package.json'), 'utf8'));
  const resolvedSteps = steps ?? buildGateSteps(pkg);
  validateStepScripts(resolvedSteps, pkg);

  /** @type {StepOutcome[]} */
  const results = [];

  for (const step of resolvedSteps) {
    if (step.hostedOnly) {
      const classified = classifyStepResult({ hostedOnly: true, reason: step.reason });
      /** @type {StepOutcome} */
      const outcome = {
        name: step.name,
        status: classified.status,
        durationMs: 0,
        reason: classified.reason,
        output: '',
      };
      results[results.length] = outcome;
      onStepFinish?.(outcome);
      continue;
    }

    onStepStart?.(step);
    const start = now();
    const raw = runner(step, { cwd });
    const end = now();
    const durationMs = Math.max(0, end - start);
    const classified = classifyStepResult(raw);
    const output = [raw.stdout ?? '', raw.stderr ?? '']
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n');

    /** @type {StepOutcome} */
    const outcome = {
      name: step.name,
      status: classified.status,
      durationMs,
      reason: classified.reason,
      output,
    };
    results[results.length] = outcome;
    onStepFinish?.(outcome);
  }

  let pass = 0;
  let fail = 0;
  let notRun = 0;
  for (const item of results) {
    if (item.status === 'PASS') pass += 1;
    else if (item.status === 'FAIL') fail += 1;
    else notRun += 1;
  }

  const exitCode = fail > 0 ? 1 : notRun > 0 ? 3 : 0;
  return {
    results,
    counts: { pass, fail, notRun },
    exitCode,
  };
}

/**
 * @param {{ results: StepOutcome[], counts: { pass: number, fail: number, notRun: number } }} outcome
 * @returns {string[]}
 */
export function formatGateSummary(outcome) {
  const nameWidth = Math.max(20, ...outcome.results.map((item) => item.name.length));
  const statusWidth = 7;
  const lines = outcome.results.map((item) => {
    const seconds = `${(item.durationMs / 1000).toFixed(1)}s`;
    const head = `${item.name.padEnd(nameWidth)}  ${item.status.padEnd(statusWidth)}  ${seconds.padStart(6)}`;
    if (item.status === 'NOT RUN') {
      return `${head}  ${item.reason}`;
    }
    return head;
  });
  return [...lines, `PASS ${outcome.counts.pass}, FAIL ${outcome.counts.fail}, NOT RUN ${outcome.counts.notRun}`];
}
