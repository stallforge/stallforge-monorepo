// Reads the Razorpay test-mode credentials from an env file the owner keeps outside every repository. Values are
// never printed, defaulted or written anywhere; callers redact them from anything they print.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const VARIABLES = ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET'];

export class UsageError extends Error {}

/** @param {string[]} argv */
export function envFileArg(argv) {
  const index = argv.indexOf('--env-file');
  const value = index === -1 ? undefined : argv[index + 1];
  return value === undefined || value === '' || value.startsWith('--') ? null : value;
}

/** @param {string} file */
function readEnvFile(file) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    env[line.slice(0, eq).trim()] = value;
  }
  return env;
}

/** @param {string} file */
function insideGitTree(file) {
  try {
    execFileSync('git', ['-C', path.dirname(file), 'rev-parse', '--is-inside-work-tree'], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * The credentials from `--env-file`, refusing a missing flag, a file inside a git working tree, a missing variable
 * and a key id that is not a test-mode key.
 * @param {string[]} argv
 * @param {string} usage
 */
export function loadCredentials(argv, usage) {
  const given = envFileArg(argv);
  if (given === null)
    throw new UsageError(`${usage}\nrefusing to run: pass --env-file <path> naming a file outside every repository`);
  const file = path.resolve(given);
  if (!fs.existsSync(file)) throw new UsageError('refusing to run: the --env-file path does not exist');
  if (insideGitTree(file)) {
    throw new UsageError(
      'refusing to run: the --env-file path is inside a git working tree; keep it outside every repository',
    );
  }
  const env = readEnvFile(file);
  const missing = VARIABLES.filter((name) => !env[name]);
  if (missing.length > 0) throw new UsageError(`refusing to run: the env file is missing ${missing.join(', ')}`);
  if (!env.RAZORPAY_KEY_ID.startsWith('rzp_test_')) {
    throw new UsageError('refusing to run: RAZORPAY_KEY_ID is not a test-mode key (it must start with rzp_test_)');
  }
  const keyId = env.RAZORPAY_KEY_ID;
  const keySecret = env.RAZORPAY_KEY_SECRET;
  return {
    keyId,
    keySecret,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET,
    apiBasic: Buffer.from(`${keyId}:${keySecret}`, 'utf8').toString('base64'),
  };
}

/**
 * Replaces every credential value in `text`, longest first.
 * @param {unknown} text
 * @param {string[]} secrets
 */
export function redact(text, secrets) {
  let out = String(text ?? '');
  const sorted = secrets
    .filter((value) => typeof value === 'string' && value.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const value of sorted) out = out.split(value).join('[redacted]');
  return out;
}
