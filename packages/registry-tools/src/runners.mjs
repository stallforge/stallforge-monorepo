// The only module that starts a process. Argument arrays only; never a shell.
import { execFile, execFileSync } from 'node:child_process';

/**
 * @param {string} file
 * @param {string[]} args
 * @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number, env?: Record<string, string> }} [options]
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
        env: options.env ?? {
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

/**
 * Tries to start one process and lets the error through. The permission-limited rebuild child calls this as a
 * control: under the permission model it must throw. Kept here because this is the only file that starts processes.
 */
export function spawnAttempt() {
  execFileSync(process.execPath, ['-e', ''], { stdio: 'ignore', timeout: 5000 });
}

export const defaultRunners = {
  /** @param {string[]} args @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number }} [options] */
  git: (args, options) => run('git', args, options),
  /** @param {string[]} args @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number }} [options] */
  npm: (args, options) => run('npm', args, options),
  /**
   * Runs this Node binary with the given arguments and exactly the given environment. An absent environment means an
   * empty one, never the parent's.
   * @param {string[]} args @param {{ cwd?: string, timeoutMs?: number, maxBuffer?: number, env?: Record<string, string> }} [options]
   */
  node: (args, options = {}) => run(process.execPath, args, { ...options, env: options.env ?? {} }),
};
