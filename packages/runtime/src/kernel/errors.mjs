// Boot failures carry the process exit code. Configuration, key and required-plugin problems exit 2; everything else exits 1.
import { EXIT } from '../runtime/exit-codes.mjs';

export class KernelError extends Error {
  /** @param {string} code @param {string} message @param {number} [exitCode] */
  constructor(code, message, exitCode = EXIT.failure) {
    super(message);
    this.name = 'KernelError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

/** @param {any} error */
export function bootExitCode(error) {
  if (Number.isInteger(error?.exitCode)) return error.exitCode;
  if (error?.code === 'config_invalid' || String(error?.code).startsWith('vault_')) return EXIT.config;
  return EXIT.failure;
}
