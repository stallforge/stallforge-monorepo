import own from '../package.json' with { type: 'json' };
import { create } from './commands/create.mjs';
import { dev } from './commands/dev.mjs';
import { doctor } from './commands/doctor.mjs';
import { pack } from './commands/pack.mjs';
import { publish } from './commands/publish.mjs';
import { test } from './commands/test.mjs';
import { validate } from './commands/validate.mjs';
import { CLI_NAME } from './lib/names.mjs';
import { UsageError } from './lib/usage.mjs';

const COMMANDS = { create, dev, test, validate, publish, pack, doctor };
const SUMMARY = {
  create: 'make a plugin from a template',
  dev: 'load the plugin in the test host and reload on change',
  test: 'run the unit tests and the slot suite of every claimed slot',
  validate: 'check the manifest, the SDK range, the bundle scan and capability use',
  publish: 'build the bundle twice and write the bundle folder and registry entry',
  pack: 'pack a bundle folder into one file for offline installs',
  doctor: 'check this machine and the plugin in the folder',
};

export const usage = () =>
  [
    `usage: ${CLI_NAME} COMMAND [options]`,
    '',
    ...Object.keys(COMMANDS).map((name) => `  ${name.padEnd(9)}${SUMMARY[name]}`),
  ].join('\n');

// Returns the exit code: 0 ok, 1 a check or an operation failed, 2 usage error.
export async function run(argv, overrides = {}) {
  const ctx = {
    cwd: process.cwd(),
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    ...overrides,
  };
  const [name, ...rest] = argv;
  if (name === undefined) {
    ctx.err(usage());
    return 2;
  }
  if (name === 'help' || name === '--help' || name === '-h') {
    ctx.out(usage());
    return 0;
  }
  if (name === '--version' || name === '-v') {
    ctx.out(own.version);
    return 0;
  }
  if (!Object.hasOwn(COMMANDS, name)) {
    ctx.err(`unknown command "${name}"`);
    ctx.err(usage());
    return 2;
  }
  try {
    return await COMMANDS[name](rest, ctx);
  } catch (error) {
    const err = /** @type {{ message?: string, code?: string }} */ (error);
    ctx.err(`${CLI_NAME} ${name}: ${err.message}`);
    return error instanceof UsageError || String(err?.code).startsWith('ERR_PARSE_ARGS') ? 2 : 1;
  }
}
