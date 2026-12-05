#!/usr/bin/env node
/**
 * Per-file wall timing for the PostgreSQL test lists.
 * Usage:
 *   node tools/pg-timing.mjs [--worker] [--files a,b] [--skip a,b] [--concurrency N]
 *   node tools/pg-timing.mjs --write-budgets
 *   node tools/pg-timing.mjs --check
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.join(root, 'test-results', 'pg-timing.json');
const budgetPath = path.join(root, 'test', 'pg-budgets.json');

/** Recorded wall time for the conformance file from the prior full suite (not re-measured here). */
export const RECORDED_CONFORMANCE = {
  file: 'test/conformance-pg.test.mjs',
  ms: 1_658_851,
  tests: null,
  note: 'from prior full test:pg (~27.6 min of ~32.1 min total); owned by the next speed plan',
};

export const parseTap = (text) => {
  const n = (key) => Number((text.match(new RegExp(`^# ${key} (\\d+)`, 'm')) ?? [])[1] ?? 0);
  return { tests: n('tests'), pass: n('pass'), fail: n('fail'), skipped: n('skipped') };
};

export function checkBudgets(report, budgets) {
  const problems = [];
  const skip = new Set(budgets.skip ?? []);
  const seen = new Set(report.files.map((f) => f.file));
  for (const [file, budget] of Object.entries(budgets.files ?? {})) {
    if (skip.has(file)) continue;
    if (!seen.has(file)) problems.push(`${file}: not in the timing report`);
    if (budget == null) problems.push(`${file}: no budget`);
  }
  for (const f of report.files) {
    if (skip.has(f.file)) continue;
    const budget = budgets.files?.[f.file];
    if (budget == null) problems.push(`${f.file}: no budget`);
    else if (f.ms > budget) problems.push(`${f.file}: ${f.ms} ms over budget ${budget} ms`);
  }
  return [...new Set(problems)];
}

export function budgetFromMs(ms) {
  return Math.ceil((ms * 1.5) / 1000) * 1000;
}

function parseList(args, flag) {
  const at = args.indexOf(flag);
  if (at < 0) return [];
  return (args[at + 1] ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function listGroups() {
  const listed = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (listed.status !== 0) {
    process.stderr.write(listed.stderr || listed.stdout);
    process.exit(listed.status ?? 1);
  }
  return JSON.parse(listed.stdout);
}

/**
 * @param {{ worker?: boolean, files?: string[] }} [opts]
 * @returns {string[]}
 */
function listFiles(opts = {}) {
  const { worker = false, files } = opts;
  if (files?.length) return files;
  const groups = listGroups();
  if (worker) return groups.worker;
  return [...groups.parallel, ...groups.serial];
}

export function runFile(file, { timingDir }) {
  const counterFile = path.join(timingDir, `${path.basename(file)}.jsonl`);
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', file], {
      cwd: root,
      env: { ...process.env, PG_REQUIRED: '1', PG_TIMING_FILE: counterFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
    });
    child.stderr.on('data', (c) => {
      out += c;
    });
    child.on('exit', (code) => {
      const counters = fs.existsSync(counterFile)
        ? fs
            .readFileSync(counterFile, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [];
      const sum = (k) => counters.reduce((a, c) => a + (c[k] ?? 0), 0);
      resolve({
        file,
        ms: Date.now() - t0,
        code: code ?? 1,
        ...parseTap(out),
        created: sum('created'),
        cloned: sum('cloned'),
      });
    });
  });
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function printTable(rows) {
  const cols = ['file', 'ms', 'tests', 'pass', 'fail', 'skipped', 'created', 'cloned'];
  const widths = Object.fromEntries(
    cols.map((c) => [c, Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length))]),
  );
  const line = (r) => cols.map((c) => String(r[c] ?? '').padEnd(widths[c])).join('  ');
  console.log(line(Object.fromEntries(cols.map((c) => [c, c]))));
  for (const r of rows) console.log(line(r));
}

function emptyBudgets(files, skip = []) {
  return {
    unit: 'ms',
    factor: 1.5,
    skip,
    files: Object.fromEntries(files.map((f) => [f, null])),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const worker = args.includes('--worker');
  const writeBudgets = args.includes('--write-budgets');
  const check = args.includes('--check');
  const filesArg = parseList(args, '--files');
  const skipArg = parseList(args, '--skip');
  const defaultSkip = [RECORDED_CONFORMANCE.file];
  const skip = new Set(skipArg.length ? skipArg : defaultSkip);
  const concAt = args.indexOf('--concurrency');
  const concurrency = concAt >= 0 ? Number(args[concAt + 1]) : 1;

  const mainFiles = listFiles({ worker: false });
  const workerFiles = listFiles({ worker: true });
  const allFiles = [...mainFiles, ...workerFiles];

  if (check) {
    if (!fs.existsSync(reportPath)) {
      console.error(`missing timing report: ${reportPath}`);
      process.exit(1);
    }
    if (!fs.existsSync(budgetPath)) {
      console.error(`missing budgets: ${budgetPath}`);
      process.exit(1);
    }
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const budgets = JSON.parse(fs.readFileSync(budgetPath, 'utf8'));
    const problems = checkBudgets(report, budgets);
    if (problems.length) {
      console.error(problems.join('\n'));
      process.exit(1);
    }
    console.log(`ok: ${report.files.length} files within budget`);
    return;
  }

  if (writeBudgets) {
    if (!fs.existsSync(reportPath)) {
      console.error(`missing timing report: ${reportPath}`);
      process.exit(1);
    }
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
    const budgets = fs.existsSync(budgetPath)
      ? JSON.parse(fs.readFileSync(budgetPath, 'utf8'))
      : emptyBudgets(allFiles, [...skip]);
    budgets.skip = [...new Set([...(budgets.skip ?? []), ...skip])];
    budgets.files ??= {};
    for (const f of allFiles) if (!Object.hasOwn(budgets.files, f)) budgets.files[f] = null;
    for (const f of report.files) budgets.files[f.file] = budgetFromMs(f.ms);
    // Recorded conformance budget (not measured in this plan).
    budgets.files[RECORDED_CONFORMANCE.file] = budgetFromMs(RECORDED_CONFORMANCE.ms);
    budgets.recorded = {
      ...(budgets.recorded ?? {}),
      [RECORDED_CONFORMANCE.file]: {
        ms: RECORDED_CONFORMANCE.ms,
        note: RECORDED_CONFORMANCE.note,
      },
    };
    fs.mkdirSync(path.dirname(budgetPath), { recursive: true });
    fs.writeFileSync(budgetPath, `${JSON.stringify(budgets, null, 2)}\n`);
    console.log(
      `wrote budgets for ${report.files.length} measured files (+ recorded skips) to ${path.relative(root, budgetPath)}`,
    );
    return;
  }

  const timingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-timing-'));
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  let results;
  if (filesArg.length || worker) {
    const listed = filesArg.length ? filesArg : listFiles({ worker });
    const files = listed.filter((f) => !skip.has(f));
    if (files.length === 0) {
      console.error('no files left to time after --skip');
      process.exit(2);
    }
    console.error(
      `timing ${files.length} files (skipped: ${[...skip].join(', ') || 'none'}) concurrency=${concurrency}`,
    );
    results = await mapPool(files, concurrency, (file) => runFile(file, { timingDir }));
  } else {
    // Parallel group first (honour --concurrency), then serial at concurrency 1.
    const groups = listGroups();
    const parallel = groups.parallel.filter((f) => !skip.has(f));
    const serial = groups.serial.filter((f) => !skip.has(f));
    console.error(
      `timing parallel=${parallel.length} serial=${serial.length} (skipped: ${[...skip].join(', ') || 'none'}) concurrency=${concurrency}`,
    );
    const parallelResults = await mapPool(parallel, concurrency, (file) => runFile(file, { timingDir }));
    const serialResults = await mapPool(serial, 1, (file) => runFile(file, { timingDir }));
    results = [...parallelResults, ...serialResults];
  }
  const totalMs = Date.now() - t0;
  // When running the worker list after main, merge into one report so budgets cover both.
  const previous =
    worker && fs.existsSync(reportPath)
      ? (() => {
          try {
            return JSON.parse(fs.readFileSync(reportPath, 'utf8'));
          } catch {
            return null;
          }
        })()
      : null;
  const mergedFiles =
    worker && previous?.files?.length
      ? [...previous.files.filter((f) => !results.some((r) => r.file === f.file)), ...results]
      : results;
  const report = {
    startedAt: previous?.startedAt ?? startedAt,
    nodeVersion: process.version,
    concurrency,
    totalMs: (previous && worker ? previous.totalMs : 0) + totalMs,
    totalTests: mergedFiles.reduce((a, r) => a + r.tests, 0),
    skipped: [...skip],
    files: mergedFiles,
  };
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  const sorted = [...results].sort((a, b) => b.ms - a.ms);
  printTable([
    ...sorted.map((r) => ({
      file: r.file,
      ms: r.ms,
      tests: r.tests,
      pass: r.pass,
      fail: r.fail,
      skipped: r.skipped,
      created: r.created,
      cloned: r.cloned,
    })),
    {
      file: 'TOTAL',
      ms: totalMs,
      tests: results.reduce((a, r) => a + r.tests, 0),
      pass: results.reduce((a, r) => a + r.pass, 0),
      fail: results.reduce((a, r) => a + r.fail, 0),
      skipped: results.reduce((a, r) => a + r.skipped, 0),
      created: results.reduce((a, r) => a + r.created, 0),
      cloned: results.reduce((a, r) => a + r.cloned, 0),
    },
  ]);
  console.log(`wrote ${path.relative(root, reportPath)}`);
  if (results.some((r) => r.code !== 0 || r.fail > 0)) process.exit(1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain)
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
