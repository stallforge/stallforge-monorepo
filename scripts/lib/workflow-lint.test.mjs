import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_WORKFLOWS, lintWorkflows } from './workflow-lint.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('defaults to release.yml and pages.yml and exits 0 when both tools succeed', () => {
  /** @type {Array<{ tool: string, args: string[] }>} */
  const calls = [];
  const result = lintWorkflows({
    cwd: repoRoot,
    runner(tool, args) {
      calls.push({ tool, args });
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    calls.map((c) => c.tool),
    ['actionlint', 'zizmor'],
  );
  for (const call of calls) {
    assert.deepEqual(call.args, [...DEFAULT_WORKFLOWS]);
  }
});

test('passes explicit file arguments to both actionlint and zizmor', () => {
  /** @type {Array<{ tool: string, args: string[] }>} */
  const calls = [];
  const result = lintWorkflows({
    files: ['.github/workflows/ci.yml'],
    cwd: repoRoot,
    runner(tool, args) {
      calls.push({ tool, args });
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.exitCode, 0);
  for (const call of calls) {
    assert.deepEqual(call.args, ['.github/workflows/ci.yml']);
  }
});

test('exits 1 and reports findings when actionlint or zizmor fails', () => {
  const result = lintWorkflows({
    cwd: repoRoot,
    runner(tool) {
      if (tool === 'zizmor') {
        return { status: 1, stdout: 'error[unpinned-uses]: unpinned action\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(
    result.errors.some((line) => line.includes('unpinned-uses')),
    result.errors.join('\n'),
  );
});

test('exits 2 with NOT RUN when either tool is not installed', () => {
  const enoent = Object.assign(new Error('spawn zizmor ENOENT'), { code: 'ENOENT' });
  const result = lintWorkflows({
    cwd: repoRoot,
    runner(tool) {
      if (tool === 'zizmor') return { status: null, stdout: '', stderr: '', error: enoent };
      return { status: 0, stdout: '', stderr: '' };
    },
  });
  assert.equal(result.exitCode, 2);
  assert.ok(
    result.notRun.some((line) => line.includes('NOT RUN') && line.includes('zizmor')),
    result.notRun.join('\n'),
  );
});

test('findings exit 1 takes precedence over missing tool exit 2', () => {
  const enoent = Object.assign(new Error('spawn zizmor ENOENT'), { code: 'ENOENT' });
  const result = lintWorkflows({
    cwd: repoRoot,
    runner(tool) {
      if (tool === 'actionlint') return { status: 1, stdout: 'syntax error in workflow\n', stderr: '' };
      return { status: null, stdout: '', stderr: '', error: enoent };
    },
  });
  assert.equal(result.exitCode, 1);
});

test('lint-workflows CLI exits 2 when tool binary is missing from PATH', () => {
  const run = spawnSync(
    process.execPath,
    [join(repoRoot, 'scripts/lint-workflows.mjs'), '.github/workflows/release.yml'],
    {
      cwd: repoRoot,
      env: { PATH: dirname(process.execPath) },
      encoding: 'utf8',
    },
  );
  assert.equal(run.status, 2);
  assert.match(run.stderr + run.stdout, /NOT RUN/);
});
