// auth <verb>: operator tools for identity migration. Never prints a hash and never takes a hash on the command line.
import fs from 'node:fs';
import { createAudit } from '../audit/audit.mjs';
import { createIdentities } from '../auth/identities.mjs';
import { IMPORT_MAX_BYTES, importPasswordRows, parseImportFile } from '../auth/password-import.mjs';
import { loadConfig } from '../config/index.mjs';
import { EXIT } from '../runtime/exit-codes.mjs';
import { prepareSystemStore } from '../store/index.mjs';
import { newId } from '../store/normalize.mjs';

const USAGE = `usage: auth import --file <path> [--dry-run] [--json]
`;
const COMMAND_LINE = Object.freeze({ type: 'system', id: 'command-line' });

function parseArgs(argv) {
  let file = null;
  let dryRun = false;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--json') json = true;
    else if (arg === '--file') {
      file = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--file=')) file = arg.slice('--file='.length);
    else return { error: `unknown argument ${arg}` };
  }
  if (file === null || file === undefined || file === '') return { error: 'missing --file' };
  return { file, dryRun, json };
}

export async function auth({ argv, env, stdout, stderr }) {
  const [verb, ...rest] = argv;
  if (verb !== 'import') {
    stderr.write(USAGE);
    return EXIT.config;
  }
  const parsed = parseArgs(rest);
  if (parsed.error) {
    stderr.write(`${parsed.error}\n${USAGE}`);
    return EXIT.config;
  }
  // Hashes only from a file so they stay out of shell history.
  let text;
  try {
    const stat = fs.statSync(parsed.file);
    if (!stat.isFile()) {
      stderr.write(`--file must point at a regular file\n`);
      return EXIT.config;
    }
    if (stat.size > IMPORT_MAX_BYTES) {
      stderr.write(`the import file must be at most ${IMPORT_MAX_BYTES} bytes\n`);
      return EXIT.config;
    }
    text = fs.readFileSync(parsed.file, 'utf8');
  } catch (error) {
    stderr.write(`could not read ${parsed.file}: ${error.message}\n`);
    return EXIT.config;
  }
  let rows;
  try {
    rows = parseImportFile(text);
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return EXIT.config;
  }
  const config = loadConfig(env);
  if (!fs.existsSync(config.paths.systemDb)) {
    stderr.write(`there is no system store at ${config.paths.systemDb}; start the server once first\n`);
    return EXIT.config;
  }
  const { store } = await prepareSystemStore({ dataDir: config.paths.dataDir });
  const audit = createAudit({ store });
  try {
    const identities = createIdentities({ audit, beforeDisable: async () => {} });
    const result = await importPasswordRows(rows, {
      store,
      identities,
      audit,
      actor: COMMAND_LINE,
      requestId: `command-line:${newId()}`,
      dryRun: parsed.dryRun,
    });
    const summary = {
      created: result.created,
      skipped: result.skipped.length,
      failed: result.failed.length,
      dry_run: result.dryRun,
      skipped_emails: result.skipped,
      failures: result.failed.map((item) => ({ index: item.index, email: item.email, error: item.error })),
    };
    if (parsed.json) {
      stdout.write(`${JSON.stringify(summary)}\n`);
    } else {
      stdout.write(
        `imported ${result.created} identity${result.created === 1 ? '' : 'ies'}; skipped ${result.skipped.length}; failed ${result.failed.length}${result.dryRun ? ' (dry run)' : ''}\n`,
      );
      for (const email of result.skipped) stdout.write(`skipped existing email ${email}\n`);
      for (const item of result.failed) {
        stdout.write(`row ${item.index}${item.email ? ` (${item.email})` : ''}: ${item.error}\n`);
      }
    }
    return result.failed.length === 0 ? EXIT.ok : EXIT.config;
  } finally {
    await audit.close();
    await store.close();
  }
}
