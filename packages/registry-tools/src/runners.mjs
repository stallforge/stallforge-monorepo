// The only module that starts a process. Argument arrays only; never a shell.
import { execFile } from 'node:child_process';

/**
 * @param {string} file
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number }} [options]
 */
const run = (file, args, options = {}) => {
  const cwd = options.cwd;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const maxBuffer = options.maxBuffer ?? 4 * 1024 * 1024;
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer,
        shell: false,
        env: {
          PATH: process.env.PATH ?? '',
          HOME: cwd,
          GIT_TERMINAL_PROMPT: '0',
        },
      },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: String(stdout),
          stderr: String(stderr),
        }),
    );
  });
};

export const defaultRunners = {
  /** @param {string[]} args @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number }} [options] */
  git: (args, options) => run('git', args, options),
  /** @param {string[]} args @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number }} [options] */
  npm: (args, options) => run('npm', args, options),
};
