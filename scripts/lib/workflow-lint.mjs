// Runs actionlint and zizmor over GitHub workflow files, reporting missing tools as exit 2 (NOT RUN).
import { spawnSync } from 'node:child_process';

export const DEFAULT_WORKFLOWS = Object.freeze([
  '.github/workflows/release.yml',
  '.github/workflows/pages.yml',
  '.github/workflows/admin-browser.yml',
]);

/**
 * @param {string} tool
 * @param {string[]} args
 * @param {{ cwd: string }} options
 * @returns {{ status: number | null, stdout: string, stderr: string, error?: NodeJS.ErrnoException }}
 */
function defaultRunner(tool, args, { cwd }) {
  const res = spawnSync(tool, args, { cwd, encoding: 'utf8' });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error,
  };
}

/**
 * @param {{
 *   files?: string[],
 *   cwd?: string,
 *   runner?: (tool: string, args: string[], options: { cwd: string }) => {
 *     status: number | null,
 *     stdout: string,
 *     stderr: string,
 *     error?: NodeJS.ErrnoException,
 *   },
 * }} [options]
 * @returns {{ exitCode: number, files: string[], errors: string[], notRun: string[], outputs: string[] }}
 */
export function lintWorkflows({ files, cwd = process.cwd(), runner = defaultRunner } = {}) {
  const targetFiles = files && files.length > 0 ? [...files] : [...DEFAULT_WORKFLOWS];
  /** @type {string[]} */
  const errors = [];
  /** @type {string[]} */
  const notRun = [];
  /** @type {string[]} */
  const outputs = [];

  for (const tool of ['actionlint', 'zizmor']) {
    const res = runner(tool, targetFiles, { cwd });
    if (res.error) {
      if (res.error.code === 'ENOENT') {
        notRun.push(`NOT RUN ${tool}: not installed`);
      } else {
        errors.push(`${tool}: ${res.error.message}`);
      }
      continue;
    }

    const combined = [res.stdout, res.stderr]
      .map((part) => part.trim())
      .filter(Boolean)
      .join('\n');

    if (res.status !== 0) {
      errors.push(combined || `${tool} exited with status ${res.status}`);
    } else if (combined) {
      outputs.push(combined);
    }
  }

  const exitCode = errors.length > 0 ? 1 : notRun.length > 0 ? 2 : 0;
  return { exitCode, files: targetFiles, errors, notRun, outputs };
}
