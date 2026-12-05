#!/usr/bin/env node
/**
 * Runs one PostgreSQL CI shard: a file list with per-file timeout, timing output,
 * and a single retry only for the known 57P01 connection-termination flake.
 *
 * Usage:
 *   node tools/run-pg-shard.mjs [--concurrency N] [--timeout-ms N] [--summary PATH] [--shard ID] [files...]
 *   node tools/run-pg-shard.mjs --shard serial
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFORMANCE_GROUPS } from '#sdk/conformance';
import { slotName } from '../test/conformance/pg-slots.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KNOWN_FLAKE = /57P01|terminating connection due to administrator command|Connection terminated/;

function resultsDir() {
  return process.env.RUN_PG_SHARD_RESULTS
    ? path.resolve(process.env.RUN_PG_SHARD_RESULTS)
    : path.join(root, 'test-results');
}

/**
 * @param {string[]} argv
 * @returns {{
 *   concurrency: number | undefined,
 *   timeoutMs: number,
 *   summary: string,
 *   shard: string | undefined,
 *   files: string[],
 * }}
 */
function parseArgs(argv) {
  /** @type {{ concurrency: number | undefined, timeoutMs: number, summary: string, shard: string | undefined, files: string[] }} */
  const out = {
    concurrency: undefined,
    timeoutMs: 180_000,
    summary: process.env.GITHUB_STEP_SUMMARY || path.join(root, 'test-results/pg-summary.md'),
    shard: undefined,
    files: [],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--concurrency') {
      out.concurrency = Number(argv[++i]);
    } else if (arg === '--timeout-ms') {
      out.timeoutMs = Number(argv[++i]);
    } else if (arg === '--summary') {
      out.summary = String(argv[++i]);
    } else if (arg === '--shard') {
      out.shard = String(argv[++i]);
    } else if (arg.startsWith('-')) {
      console.error(`run-pg-shard: unknown option ${arg}`);
      process.exit(2);
    } else {
      out.files.push(arg);
    }
  }
  return out;
}

function defaultConcurrency() {
  const fromEnv = Number(process.env.PG_TEST_CONCURRENCY);
  if (Number.isFinite(fromEnv) && fromEnv >= 1) return Math.floor(fromEnv);
  const n = os.availableParallelism?.() ?? os.cpus().length;
  return Math.min(4, Math.max(1, n));
}

function appendSummary(summaryPath, line) {
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
  fs.appendFileSync(summaryPath, `${line}\n`);
}

function stripTestContext(env) {
  for (const key of Object.keys(env)) {
    if (key.startsWith('NODE_TEST')) delete env[key];
  }
  return env;
}

function childEnv(extra = {}) {
  return stripTestContext({ ...process.env, PG_REQUIRED: '1', ...extra });
}

function spawnTest(file, { timeoutMs, env }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, ['--test', '--test-concurrency=1', `--test-timeout=${timeoutMs}`, file], {
      cwd: root,
      env: childEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    const onChunk = (chunk) => {
      const text = chunk.toString();
      output += text;
      process.stdout.write(text);
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
    const timer = setTimeout(() => {
      if (settled) return;
      output += `\n[run-pg-shard] timed out after ${timeoutMs}ms: ${file}\n`;
      process.stdout.write(output.slice(-output.length));
      child.kill('SIGKILL');
    }, timeoutMs + 1_000);
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const timedOut = signal === 'SIGKILL' && Date.now() - started >= timeoutMs;
      if (timedOut) {
        output += `\n[run-pg-shard] killed hung file: ${file}\n`;
      }
      resolve({
        file,
        code: code === 0 && !signal ? 0 : 1,
        output,
        ms: Date.now() - started,
        signal,
        timedOut,
      });
    });
  });
}

async function runFile(file, opts) {
  const first = await spawnTest(file, opts);
  if (first.code === 0 || !KNOWN_FLAKE.test(first.output)) {
    return { ...first, retried: false, status: first.code === 0 ? 'passed' : 'failed' };
  }
  const notice = `RETRIED known flake: ${file}, first failure matched connection termination`;
  console.error(notice);
  appendSummary(opts.summaryPath, notice);
  const retriesPath = path.join(resultsDir(), 'pg-retries.json');
  fs.mkdirSync(path.dirname(retriesPath), { recursive: true });
  let retries = [];
  if (fs.existsSync(retriesPath)) {
    try {
      retries = JSON.parse(fs.readFileSync(retriesPath, 'utf8'));
    } catch {
      retries = [];
    }
  }
  retries.push({ file, notice, at: new Date().toISOString() });
  fs.writeFileSync(retriesPath, `${JSON.stringify(retries, null, 2)}\n`);
  const second = await spawnTest(file, opts);
  return {
    ...second,
    retried: true,
    firstOutput: first.output,
    status: second.code === 0 ? 'passed after retry' : 'failed',
  };
}

async function mapPool(files, concurrency, runOne) {
  const results = new Array(files.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, files.length) || 1 }, async () => {
    while (next < files.length) {
      const index = next;
      next += 1;
      results[index] = await runOne(files[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

function clearConformanceResults() {
  const dir = path.join(resultsDir(), 'conformance');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.json')) fs.rmSync(path.join(dir, name), { force: true });
  }
}

async function runConformanceGroups(summaryPath, timeoutMs) {
  clearConformanceResults();
  const results = [];
  const concurrency = Math.min(4, CONFORMANCE_GROUPS.length);
  const runId = process.env.CONFORMANCE_RUN_ID || randomBytes(4).toString('hex');
  process.env.CONFORMANCE_RUN_ID = runId;
  const jobs = CONFORMANCE_GROUPS.map((group, index) => ({
    group,
    file: 'test/conformance-pg-group.test.mjs',
    env: {
      CONFORMANCE_RUN_ID: runId,
      CONFORMANCE_GROUP: group,
      CONFORMANCE_SLOT_INDEX: String(index),
      CONFORMANCE_SLOT: slotName(index),
    },
  }));
  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor];
      cursor += 1;
      const result = await runFile(job.file, {
        timeoutMs,
        env: job.env,
        summaryPath,
      });
      results.push({ ...result, file: `${job.file}#${job.group}` });
    }
  });
  await Promise.all(workers);
  return results;
}

function resolveShardFiles(shard) {
  const listed = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--shard', shard, '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (listed.status !== 0) {
    process.stderr.write(listed.stderr || listed.stdout);
    process.exit(listed.status ?? 1);
  }
  return JSON.parse(listed.stdout);
}

async function main() {
  stripTestContext(process.env);
  const args = parseArgs(process.argv.slice(2));
  const summaryPath = path.resolve(args.summary);
  const outDir = resultsDir();
  fs.mkdirSync(outDir, { recursive: true });

  let files = args.files;
  let serialMode = false;
  if (args.shard) {
    const planned = resolveShardFiles(args.shard);
    files = planned.files;
    serialMode = args.shard === 'serial' || planned.conformance === true;
  }
  if (files.length === 0 && !serialMode) {
    console.error('run-pg-shard: no files to run');
    process.exit(2);
  }

  const concurrency =
    typeof args.concurrency === 'number' && Number.isFinite(args.concurrency) && args.concurrency >= 1
      ? Math.floor(args.concurrency)
      : serialMode
        ? 1
        : defaultConcurrency();

  /** @type {{ startedAt: string, shard?: string, concurrency: number, timeoutMs: number, files: { file: string, ms: number, code: number, status: string, retried: boolean }[], totalMs?: number }} */
  const timing = {
    startedAt: new Date().toISOString(),
    shard: args.shard,
    concurrency,
    timeoutMs: args.timeoutMs,
    files: [],
  };
  const failuresLog = path.join(outDir, 'pg-failures.log');
  fs.writeFileSync(failuresLog, '');
  const retriesPath = path.join(outDir, 'pg-retries.json');
  if (fs.existsSync(retriesPath)) fs.rmSync(retriesPath);

  let results = [];
  if (serialMode) {
    console.error('run-pg-shard: conformance groups');
    results = results.concat(await runConformanceGroups(summaryPath, args.timeoutMs));
    console.error(`run-pg-shard: serial files concurrency=1 count=${files.length}`);
    for (const file of files) {
      const result = await runFile(file, {
        timeoutMs: args.timeoutMs,
        env: { CONFORMANCE_MERGE: '1' },
        summaryPath,
      });
      results.push(result);
    }
  } else {
    console.error(`run-pg-shard: ${files.length} files concurrency=${concurrency}`);
    results = await mapPool(files, concurrency, (file) =>
      runFile(file, { timeoutMs: args.timeoutMs, env: {}, summaryPath }),
    );
  }

  let failed = 0;
  for (const result of results) {
    timing.files.push({
      file: result.file,
      ms: result.ms,
      code: result.code,
      status: result.status,
      retried: Boolean(result.retried),
    });
    if (result.code !== 0) {
      failed = 1;
      fs.appendFileSync(failuresLog, `\n===== ${result.file} =====\n${result.output}\n`);
    }
  }
  timing.totalMs = timing.files.reduce((sum, entry) => sum + entry.ms, 0);
  fs.writeFileSync(path.join(outDir, 'pg-timing.json'), `${JSON.stringify(timing, null, 2)}\n`);
  process.exit(failed);
}

main();
