// Hand-written argument parser for the registry maintainer tool. Keys and paths come only from argv.
import { brand } from '#contracts/brand';
import { indexBuild } from './build-index.mjs';
import { keysCertify } from './certify.mjs';
import { keysGenerate } from './keys.mjs';
import { indexSign } from './sign-index.mjs';
import { indexVerify } from './verify-index.mjs';

const BIN = `${brand.cliName}-registry`;

function usage() {
  return [
    `usage: ${BIN} <group> <command> [options]`,
    '',
    '  keys generate  --out <dir> --id <name>',
    '  keys certify   --root-key <pem> --root-id <id> --signing-public <file> --key-id <id> --days <n> --out <dir>',
    '  index build    --entries <dir> --out <dir> --signing-key-id <id> [--reviews <dir>] [--previous <index.json>] [--lifetime-days 14]',
    '  index sign     --index <file> --signing-key <pem> --cert <signing-key.json> --cert-sig <file> --root-keys <root-keys.json>',
    '  index verify   --dir <dir> --root-keys <file> [--last-version n]',
  ].join('\n');
}

export function parseArgs(argv) {
  const [group, command, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith('--')) {
      throw Object.assign(new Error(`unexpected argument ${token}`), { code: 'ERR_USAGE' });
    }
    const name = token.slice(2);
    const value = rest[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw Object.assign(new Error(`flag --${name} needs a value`), { code: 'ERR_USAGE' });
    }
    flags[name] = value;
    i += 1;
  }
  return { group, command, flags };
}

export async function run(argv, overrides = {}) {
  const outLines = [];
  const errLines = [];
  const ctx = {
    out: (line) => {
      outLines.push(line);
      if (!overrides.capture) process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      errLines.push(line);
      if (!overrides.capture) process.stderr.write(`${line}\n`);
    },
    now: overrides.now ?? new Date(),
    readFile: overrides.readFile,
    ...overrides,
  };

  if (argv.length === 0 || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
    ctx.out(usage());
    return overrides.capture ? { code: 0, out: outLines.join('\n'), err: errLines.join('\n') } : 0;
  }

  let group;
  let command;
  let flags;
  try {
    ({ group, command, flags } = parseArgs(argv));
  } catch (error) {
    const err = /** @type {{ message?: string }} */ (error);
    ctx.err(err.message ?? String(error));
    ctx.err(usage());
    return overrides.capture ? { code: 2, out: outLines.join('\n'), err: errLines.join('\n') } : 2;
  }

  try {
    let result;
    if (group === 'keys' && command === 'generate') result = keysGenerate(flags);
    else if (group === 'keys' && command === 'certify') {
      result = keysCertify(flags, { now: ctx.now, readFile: ctx.readFile });
    } else if (group === 'index' && command === 'build') result = indexBuild(flags, { now: ctx.now });
    else if (group === 'index' && command === 'sign') {
      result = indexSign(flags, { now: ctx.now, readFile: ctx.readFile });
    } else if (group === 'index' && command === 'verify') {
      result = indexVerify(flags, { now: ctx.now });
    } else {
      ctx.err(`unknown command "${group ?? ''} ${command ?? ''}"`.trim());
      ctx.err(usage());
      return overrides.capture ? { code: 2, out: outLines.join('\n'), err: errLines.join('\n') } : 2;
    }
    if (result.out) ctx.out(result.out);
    return overrides.capture ? { code: result.code, out: outLines.join('\n'), err: errLines.join('\n') } : result.code;
  } catch (error) {
    const err = /** @type {{ message?: string, code?: string }} */ (error);
    ctx.err(`${BIN}: ${err.message ?? String(error)}`);
    const code = err.code === 'ERR_USAGE' ? 2 : 1;
    return overrides.capture ? { code, out: outLines.join('\n'), err: errLines.join('\n') } : code;
  }
}
