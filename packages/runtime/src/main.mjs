// Process entry: node src/main.mjs [command]. The default command is serve. Commands live in src/commands.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { COMMANDS } from './commands/index.mjs';
import { bootExitCode } from './kernel/errors.mjs';
import { EXIT } from './runtime/exit-codes.mjs';

export async function main({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  const [name = 'serve', ...rest] = argv;
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (command === undefined) {
    stderr.write(`unknown command "${name}"; available: ${Object.keys(COMMANDS).join(', ')}\n`);
    return EXIT.config;
  }
  try {
    return await command({ argv: rest, env, stdout, stderr });
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    stderr.write(`${err?.message ?? String(error)}\n`);
    return bootExitCode(error);
  }
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
if (invoked) {
  const code = await main();
  if (code !== null) process.exitCode = code;
}
