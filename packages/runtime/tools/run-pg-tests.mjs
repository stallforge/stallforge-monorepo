#!/usr/bin/env node
/**
 * Runs Postgres test groups: parallel (concurrency N, capped at 4), then
 * conformance groups (one process per group on a slot), then serial
 * (concurrency 1). With --worker, runs the worker list only. Each stage has its
 * own log, timeout, cleanup and leak check.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun } from '../../../scripts/lib/test-resources.mjs';
import { slotName } from '../test/conformance/pg-slots.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(root, '../..');
const args = process.argv.slice(2);
const worker = args.includes('--worker');

const STAGE_TIMEOUT_MS = {
  parallel: Number(process.env.PG_TEST_PARALLEL_TIMEOUT_MS ?? 20 * 60_000),
  conformance: Number(process.env.PG_TEST_CONFORMANCE_TIMEOUT_MS ?? 15 * 60_000),
  serial: Number(process.env.PG_TEST_SERIAL_TIMEOUT_MS ?? 20 * 60_000),
  worker: Number(process.env.PG_TEST_WORKER_TIMEOUT_MS ?? 20 * 60_000),
};

function listJson() {
  const result = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    process.stderr.write(result.stderr || result.stdout);
    process.exit(result.status ?? 1);
  }
  return JSON.parse(result.stdout);
}

function concurrency(defaultValue) {
  const fromEnv = Number(process.env.PG_TEST_CONCURRENCY);
  if (Number.isFinite(fromEnv) && fromEnv >= 1) return Math.min(4, Math.floor(fromEnv));
  return Math.min(4, defaultValue);
}

function clearConformanceResults() {
  const dir = path.join(root, 'test-results/conformance');
  fs.mkdirSync(dir, { recursive: true });
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.json')) fs.rmSync(path.join(dir, name), { force: true });
  }
}

function runGroup(label, files, n, extraEnv = {}) {
  if (files.length === 0) return Promise.resolve(0);
  console.error(`pg-tests ${label}: ${files.length} files concurrency=${n}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', `--test-concurrency=${n}`, ...files], {
      cwd: root,
      env: { ...process.env, PG_REQUIRED: '1', ...extraEnv },
      stdio: 'inherit',
    });
    child.on('exit', (code) => resolve(code ?? 1));
  });
}

async function mapPool(jobs, n) {
  let failed = 0;
  let next = 0;
  const workers = Array.from({ length: Math.min(n, jobs.length) }, async () => {
    while (next < jobs.length) {
      const i = next;
      next += 1;
      const code = await jobs[i]();
      if (code !== 0) failed = code;
    }
  });
  await Promise.all(workers);
  return failed;
}

function runConformanceGroups(entries, n, runId) {
  if (!entries?.length) return Promise.resolve(0);
  console.error(`pg-tests conformance: ${entries.length} groups concurrency=${n}`);
  clearConformanceResults();
  const workers = Math.min(n, 4, entries.length);
  const previous = process.env.CONFORMANCE_RUN_ID;
  process.env.CONFORMANCE_RUN_ID = runId;
  const runners = entries.map((entry, index) => {
    const slotIndex = index;
    const slot = slotName(slotIndex);
    return () =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, ['--test', '--test-concurrency=1', entry.file], {
          cwd: root,
          env: {
            ...process.env,
            PG_REQUIRED: '1',
            CONFORMANCE_RUN_ID: runId,
            CONFORMANCE_GROUP: entry.group,
            CONFORMANCE_SLOT_INDEX: String(slotIndex),
            CONFORMANCE_SLOT: slot,
          },
          stdio: 'inherit',
        });
        child.on('exit', (code, signal) => {
          if (signal) resolve(1);
          else resolve(code ?? 1);
        });
      });
  });
  return mapPool(runners, workers).finally(() => {
    if (previous === undefined) delete process.env.CONFORMANCE_RUN_ID;
    else process.env.CONFORMANCE_RUN_ID = previous;
  });
}

async function sweepTemplates(run) {
  const url = process.env.PG_TEST_URL;
  if (!url) {
    run.log('info', 'template sweep skipped: PG_TEST_URL unset');
    return;
  }
  const psql = spawnSync(
    'psql',
    [
      url,
      '-Atc',
      `SELECT datname FROM pg_database WHERE datname LIKE 'sft_%_tpl_%' OR datname LIKE 'sft_%_slot_%' OR datname LIKE 'rt_tpl_%' OR datname LIKE 'conf_slot_%' OR datname LIKE 'conf_tpl_%'`,
    ],
    { encoding: 'utf8' },
  );
  if (psql.status !== 0) return;
  const names = psql.stdout
    .trim()
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const name of names) {
    if (name.startsWith('rt_tpl_')) {
      const pidMatch = /^rt_tpl_(\d+)_/.exec(name);
      if (pidMatch) {
        const pid = Number(pidMatch[1]);
        try {
          process.kill(pid, 0);
          continue;
        } catch {
          // gone
        }
      }
    }
    run.log('info', 'dropping leftover template or slot', { name });
    spawnSync('psql', [url, '-c', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`], {
      encoding: 'utf8',
    });
  }
}

async function runStage(stageName, work, timeoutMs) {
  const run = createRun({
    name: `pg-${stageName}`,
    logRoot: path.join(monorepoRoot, '.test-logs'),
  });
  const uninstall = run.installSignalHandlers();
  run.log('info', `stage start ${stageName}`, { timeoutMs });
  run.register({
    kind: 'suite',
    id: `stage-${stageName}`,
    name: stageName,
    cleanup: async () => {
      await sweepTemplates(run).catch(() => {});
    },
  });
  let timedOut = false;
  let timer;
  try {
    const code = await Promise.race([
      work(run),
      new Promise((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          run.log('error', `stage timeout ${stageName}`, { timeoutMs });
          resolve(1);
        }, timeoutMs);
      }),
    ]);
    clearTimeout(timer);
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
    if (timedOut) return 1;
    return code;
  } catch (error) {
    clearTimeout(timer);
    run.log('error', `stage failed ${stageName}`, { error: String(error) });
    await run.cleanupAll().catch(() => {});
    try {
      run.summary();
      run.leakCheck();
    } catch {
      /* leak check may throw */
    }
    return 1;
  } finally {
    uninstall();
  }
}

async function main() {
  const lists = listJson();
  let failed = false;
  if (worker) {
    const n = concurrency(1);
    const code = await runStage('worker', () => runGroup('worker', lists.worker, n), STAGE_TIMEOUT_MS.worker);
    if (code !== 0) {
      console.error('pg-tests: worker group failed');
      failed = true;
    }
  } else {
    const parallelN = concurrency(Math.min(4, os.availableParallelism?.() ?? os.cpus().length));
    const parallelCode = await runStage(
      'parallel',
      () => runGroup('parallel', lists.parallel, parallelN),
      STAGE_TIMEOUT_MS.parallel,
    );
    if (parallelCode !== 0) {
      console.error('pg-tests: parallel group failed');
      failed = true;
    }

    const conformanceN = concurrency(Math.min(4, os.availableParallelism?.() ?? os.cpus().length));
    const conformanceCode = await runStage(
      'conformance',
      (run) => {
        const shortId = run.runId.split('-').at(-1);
        return runConformanceGroups(lists.conformance ?? [], conformanceN, shortId);
      },
      STAGE_TIMEOUT_MS.conformance,
    );
    if (conformanceCode !== 0) {
      console.error('pg-tests: conformance groups failed');
      failed = true;
    }

    const serialCode = await runStage(
      'serial',
      () => runGroup('serial', lists.serial, 1, { CONFORMANCE_MERGE: '1' }),
      STAGE_TIMEOUT_MS.serial,
    );
    if (serialCode !== 0) {
      console.error('pg-tests: serial group failed');
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}

main();
