// Hand-written argument parser for the registry maintainer tool. Keys and paths come only from argv.
import fs from 'node:fs';
import path from 'node:path';
import { brand } from '#contracts/brand';
import { parseIndex } from '#contracts/src/registry/index-format.mjs';
import { indexBuild } from './build-index.mjs';
import { keysCertify } from './certify.mjs';
import { parsePointer } from './entries/pointer.mjs';
import { prepareAll, prepareFromPointerFile, prepareVersion } from './entries/prepare.mjs';
import { readBoundedFile, readJsonFiles } from './fs-safe.mjs';
import { runGate } from './gate/gate.mjs';
import { formatGateReport } from './gate/report.mjs';
import { initRegistry } from './init.mjs';
import { keysGenerate } from './keys.mjs';
import { fetchSources } from './rebuild/fetch.mjs';
import { loadPlan, runRebuild } from './rebuild/run.mjs';
import { makeReviewDecision } from './review/decide.mjs';
import { findPreviousEntry, formatReasons, reviewNeeded } from './review/needed.mjs';
import { loadReviewers, loadReviewRecords } from './review/records.mjs';
import { defaultRunners } from './runners.mjs';
import { indexSign } from './sign-index.mjs';
import { loadPreparedEntries, siteBuild } from './site/build.mjs';
import { siteSign } from './site/sign.mjs';
import { indexVerify } from './verify-index.mjs';

const BIN = `${brand.cliName}-registry`;

function usage() {
  return [
    `usage: ${BIN} <group> <command> [options]`,
    '',
    '  keys generate  --out <dir> --id <name>',
    '  keys certify   --root-key <pem> --root-id <id> --signing-public <file> --key-id <id> --days <n> --out <dir>',
    '  index build    --entries <dir> --out <dir> --signing-key-id <id> [--reviews <dir> --reviewers <file>] [--previous <index.json>] [--lifetime-days 14]',
    '  index sign     --index <file> --signing-key <pem> --cert <signing-key.json> --cert-sig <file> --root-keys <root-keys.json>',
    '  index verify   --dir <dir> --root-keys <file> [--last-version n]',
    '  entries prepare --pointer <file> --version <v> --work <dir> --out <dir> [--previous <index.json>]',
    '  entries prepare-all --entries <dir> --work <dir> --out <dir> [--previous <index.json>]',
    '  gate run       --pointer <file> --version <v> --work <dir> [--previous <index.json>] [--format text|json]',
    '  gate run-all   --entries <dir> --work <dir> [--previous <index.json>] [--format text|json]',
    '  review check   --entries <dir> --reviews <dir> --reviewers <file> [--previous <index.json>]',
    '  rebuild fetch  --entries <dir> --prepared <dir> --out <dir>',
    '  rebuild run    --plan <file> --out <dir> [--previous <index.json>] [--require-os-isolation]',
    '  site build     --built <dir> --reviews <dir> --reviewers <file> --signing-key-id <id> --out <dir> [--previous <index.json>]',
    '  site sign      --site <dir> --signing-key <pem> --cert <signing-key.json> --cert-sig <file> --root-keys <file>',
    '  init           --out <dir> --org <org> [--repo registry] [--tools-version <v>]',
  ].join('\n');
}

const OS_FLAG = 'require-os-isolation';

function parseFlags(tokens) {
  const flags = {};
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token.startsWith('--')) {
      throw Object.assign(new Error(`unexpected argument ${token}`), { code: 'ERR_USAGE' });
    }
    const name = token.slice(2);
    if (name === OS_FLAG) {
      throw Object.assign(new Error(`flag --${name} only belongs to rebuild run`), { code: 'ERR_USAGE' });
    }
    const value = tokens[i + 1];
    if (value === undefined || value.startsWith('--')) {
      throw Object.assign(new Error(`flag --${name} needs a value`), { code: 'ERR_USAGE' });
    }
    flags[name] = value;
    i += 1;
  }
  return flags;
}

export function parseArgs(argv) {
  const [group, command, ...rest] = argv;
  if (group === 'init') {
    // Top-level command: init --out <dir> --org <org> ...
    const tokens = command === undefined ? [] : [command, ...rest];
    return { group: 'init', command: 'run', flags: parseFlags(tokens) };
  }
  if (group === 'rebuild' && command === 'run') {
    // The one flag without a value; it is accepted here and nowhere else.
    const flag = rest.includes(`--${OS_FLAG}`);
    const flags = parseFlags(rest.filter((token) => token !== `--${OS_FLAG}`));
    return { group, command, flags: flag ? { ...flags, [OS_FLAG]: 'true' } : flags };
  }
  return { group, command, flags: parseFlags(rest) };
}

/** @returns {any} */
function loadPrevious(file) {
  if (!file) return null;
  const parsed = parseIndex(readBoundedFile(file, { label: 'previous index' }));
  if (!parsed.ok) throw new Error(`previous index is invalid: ${parsed.errors[0]}`);
  return parsed.index;
}

function mapGitRepository(runners, repository, localPath) {
  return {
    ...runners,
    git: (args, options) => {
      const mapped = args.map((arg) => (arg === repository ? localPath : arg));
      return runners.git(mapped, options);
    },
  };
}

async function entriesPrepare(flags, ctx) {
  if (!flags.pointer || !flags.version || !flags.work || !flags.out) {
    throw Object.assign(new Error('entries prepare needs --pointer, --version, --work and --out'), {
      code: 'ERR_USAGE',
    });
  }
  /** @type {any} */
  const previous = loadPrevious(flags.previous);
  const result = await prepareFromPointerFile({
    pointerFile: flags.pointer,
    version: flags.version,
    workDir: flags.work,
    outDir: flags.out,
    previousIndex: previous,
    runners: ctx.runners ?? defaultRunners,
    now: ctx.now,
    checkPlugin: ctx.checkPlugin,
    readFile: ctx.readFile ?? ((file) => fs.readFileSync(file)),
  });
  return { code: result.code, out: result.out };
}

async function entriesPrepareAll(flags, ctx) {
  if (!flags.entries || !flags.work || !flags.out) {
    throw Object.assign(new Error('entries prepare-all needs --entries, --work and --out'), {
      code: 'ERR_USAGE',
    });
  }
  /** @type {any} */
  const previous = loadPrevious(flags.previous);
  const result = await prepareAll({
    entriesDir: flags.entries,
    workDir: flags.work,
    outDir: flags.out,
    previousIndex: previous,
    runners: ctx.runners ?? defaultRunners,
    now: ctx.now,
    checkPlugin: ctx.checkPlugin,
  });
  return { code: result.code, out: result.out };
}

async function rebuildFetch(flags, ctx) {
  if (!flags.entries || !flags.prepared || !flags.out) {
    throw Object.assign(new Error('rebuild fetch needs --entries, --prepared and --out'), { code: 'ERR_USAGE' });
  }
  const result = await fetchSources({
    entriesDir: flags.entries,
    preparedDir: flags.prepared,
    outDir: flags.out,
    runners: { ...defaultRunners, ...ctx.runners },
  });
  return { code: result.code, out: result.out };
}

async function rebuildRun(flags, ctx) {
  if (!flags.plan || !flags.out) {
    throw Object.assign(new Error('rebuild run needs --plan and --out'), { code: 'ERR_USAGE' });
  }
  const { items } = loadPlan(flags.plan);
  /** @type {any} */
  const previous = loadPrevious(flags.previous);
  const result = await runRebuild({
    items,
    outDir: flags.out,
    runners: { ...defaultRunners, ...ctx.runners },
    toolsRoot: ctx.toolsRoot,
    childFile: ctx.childFile,
    requireOsIsolation: flags[OS_FLAG] === 'true',
    osProbe: ctx.osProbe,
    previousIndex: previous,
  });
  return { code: result.code, out: result.out };
}

async function gateRun(flags, ctx) {
  if (!flags.pointer || !flags.version || !flags.work) {
    throw Object.assign(new Error('gate run needs --pointer, --version and --work'), {
      code: 'ERR_USAGE',
    });
  }
  const format = flags.format ?? 'text';
  if (format !== 'text' && format !== 'json') {
    throw Object.assign(new Error('--format must be text or json'), { code: 'ERR_USAGE' });
  }
  const previous = loadPrevious(flags.previous);
  const readFile = ctx.readFile ?? ((file) => fs.readFileSync(file));
  const parsed = parsePointer(readFile(flags.pointer));
  if (!parsed.ok || !parsed.pointer) {
    return { code: 1, out: parsed.errors.join('\n') };
  }
  const runners = ctx.runners ?? defaultRunners;
  const pointer = parsed.pointer;
  const prepared = await prepareVersion({
    pointer,
    version: flags.version,
    workDir: flags.work,
    runners,
    previousIndex: previous,
    now: ctx.now,
    checkPlugin: ctx.checkPlugin,
  });
  if (!prepared.ok || !prepared.entry || !prepared.bundleDir || !prepared.sourceDir) {
    const fake = {
      ok: false,
      name: pointer.name,
      version: flags.version,
      checks: [
        {
          id: 'manifest',
          status: 'fail',
          message: (prepared.problems ?? ['prepare failed'])[0],
        },
      ],
    };
    return { code: 1, out: formatGateReport(fake, format) };
  }
  const gate = await runGate({
    pointer,
    version: flags.version,
    sourceDir: prepared.sourceDir,
    bundleDir: prepared.bundleDir,
    entry: prepared.entry,
    previousIndex: previous,
    runners,
    checkPlugin: ctx.checkPlugin,
    checkResult: prepared.checkResult,
    runSlotSuite: ctx.runSlotSuite,
    hasSuite: ctx.hasSuite,
  });
  return { code: gate.ok ? 0 : 1, out: formatGateReport(gate, format) };
}

/** @param {string} entriesDir */
function loadEntriesForReview(entriesDir) {
  const root = path.resolve(entriesDir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`entries folder ${root} is not a directory`);
  }
  const names = fs.readdirSync(root);
  const hasBuilt = names.some((name) => name.endsWith('.entry.json'));
  if (hasBuilt) {
    return loadPreparedEntries(root).map((row) => ({ file: row.file, value: row.entry }));
  }
  return readJsonFiles(root, { label: 'entries folder' });
}

export function reviewCheck(flags, ctx) {
  if (!flags.entries || !flags.reviews || !flags.reviewers) {
    throw Object.assign(new Error('review check needs --entries, --reviews and --reviewers'), {
      code: 'ERR_USAGE',
    });
  }
  const previous = loadPrevious(flags.previous);
  const records = loadReviewRecords(flags.reviews);
  const reviewers = loadReviewers(flags.reviewers);
  const decide = makeReviewDecision({ records, reviewers, now: ctx.now });
  const loaded = loadEntriesForReview(flags.entries);
  const lines = [];
  let blocked = 0;
  let okCount = 0;
  for (const { value: entry } of loaded) {
    const name = entry?.name;
    const version = entry?.version;
    if (typeof name !== 'string' || typeof version !== 'string') {
      lines.push('invalid entry: missing name or version');
      blocked += 1;
      continue;
    }
    const decision = decide(entry);
    const needed = reviewNeeded({
      entry,
      previous: findPreviousEntry(previous, name),
    });
    if (needed.required && decision.reviewed !== true) {
      lines.push(`${name}@${version}: needs review: ${formatReasons(needed.reasons)}`);
      blocked += 1;
    } else if (decision.reviewed === true) {
      lines.push(`${name}@${version}: ok (reviewed)`);
      okCount += 1;
    } else {
      lines.push(`${name}@${version}: ok`);
      okCount += 1;
    }
  }
  lines.push(`summary: ${okCount} ok, ${blocked} need review`);
  return { code: blocked > 0 ? 1 : 0, out: lines.join('\n') };
}

async function gateRunAll(flags, ctx) {
  if (!flags.entries || !flags.work) {
    throw Object.assign(new Error('gate run-all needs --entries and --work'), { code: 'ERR_USAGE' });
  }
  const format = flags.format ?? 'text';
  if (format !== 'text' && format !== 'json') {
    throw Object.assign(new Error('--format must be text or json'), { code: 'ERR_USAGE' });
  }
  const previous = loadPrevious(flags.previous);
  const { listJsonFiles } = await import('./fs-safe.mjs');
  const files = listJsonFiles(flags.entries, { label: 'entries folder' });
  const blocks = [];
  let failed = 0;
  for (const file of files) {
    const parsed = parsePointer(readBoundedFile(file));
    if (!parsed.ok || !parsed.pointer) {
      failed += 1;
      blocks.push(`${path.basename(file)}: pointer invalid: ${parsed.errors[0]}`);
      continue;
    }
    /** @type {NonNullable<typeof parsed.pointer>} */
    const pointer = parsed.pointer;
    for (const row of pointer.versions) {
      const versionWork = path.join(flags.work, `${pointer.name}-${row.version}`);
      fs.rmSync(versionWork, { recursive: true, force: true });
      fs.mkdirSync(versionWork, { recursive: true });
      const runners = ctx.runners ?? defaultRunners;
      const prepared = await prepareVersion({
        pointer,
        version: row.version,
        workDir: versionWork,
        runners,
        previousIndex: previous,
        now: ctx.now,
        checkPlugin: ctx.checkPlugin,
      });
      if (!prepared.ok || !prepared.entry || !prepared.bundleDir || !prepared.sourceDir) {
        failed += 1;
        blocks.push(`${pointer.name}@${row.version}: prepare failed: ${(prepared.problems ?? ['unknown'])[0]}`);
        continue;
      }
      const gate = await runGate({
        pointer,
        version: row.version,
        sourceDir: prepared.sourceDir,
        bundleDir: prepared.bundleDir,
        entry: prepared.entry,
        previousIndex: previous,
        runners,
        checkPlugin: ctx.checkPlugin,
        checkResult: prepared.checkResult,
        runSlotSuite: ctx.runSlotSuite,
        hasSuite: ctx.hasSuite,
      });
      if (!gate.ok) failed += 1;
      const failures = gate.checks.filter((check) => check.status === 'fail');
      if (failures.length > 0) {
        blocks.push(
          `${gate.name}@${gate.version}:\n${failures.map((check) => `  fail ${check.id}: ${check.message}`).join('\n')}`,
        );
      } else {
        blocks.push(`${gate.name}@${gate.version}: gate passed`);
      }
    }
  }
  const out =
    format === 'json'
      ? `${JSON.stringify({ ok: failed === 0, failed, reports: blocks }, null, 2)}\n`
      : blocks.join('\n\n');
  return { code: failed > 0 ? 1 : 0, out };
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
    runners: overrides.runners,
    checkPlugin: overrides.checkPlugin,
    runSlotSuite: overrides.runSlotSuite,
    hasSuite: overrides.hasSuite,
    mapGitRepository,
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
    } else if (group === 'entries' && command === 'prepare') {
      result = await entriesPrepare(flags, ctx);
    } else if (group === 'entries' && command === 'prepare-all') {
      result = await entriesPrepareAll(flags, ctx);
    } else if (group === 'gate' && command === 'run') {
      result = await gateRun(flags, ctx);
    } else if (group === 'gate' && command === 'run-all') {
      result = await gateRunAll(flags, ctx);
    } else if (group === 'rebuild' && command === 'fetch') {
      result = await rebuildFetch(flags, ctx);
    } else if (group === 'rebuild' && command === 'run') {
      result = await rebuildRun(flags, ctx);
    } else if (group === 'review' && command === 'check') {
      result = reviewCheck(flags, ctx);
    } else if (group === 'site' && command === 'build') {
      result = siteBuild(flags, { now: ctx.now });
    } else if (group === 'site' && command === 'sign') {
      result = siteSign(flags, { now: ctx.now, readFile: ctx.readFile });
    } else if (group === 'init' && command === 'run') {
      result = initRegistry(flags, ctx);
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
