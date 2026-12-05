#!/usr/bin/env node
/**
 * Runs Postgres test groups: parallel (concurrency N, capped at 4), then serial
 * (concurrency 1). With --worker, runs the worker list only. Each group is one
 * stage with its own log, timeout, cleanup and leak check.
 */
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRun } from '../../../scripts/lib/test-resources.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepoRoot = path.resolve(root, '../..');
const args = process.argv.slice(2);
const worker = args.includes('--worker');

const STAGE_TIMEOUT_MS = {
  parallel: Number(process.env.PG_TEST_PARALLEL_TIMEOUT_MS ?? 20 * 60_000),
  serial: Number(process.env.PG_TEST_SERIAL_TIMEOUT_MS ?? 45 * 60_000),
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

function runGroup(label, files, n) {
  if (files.length === 0) return Promise.resolve(0);
  console.error(`pg-tests ${label}: ${files.length} files concurrency=${n}`);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--test', `--test-concurrency=${n}`, ...files], {
      cwd: root,
      env: { ...process.env, PG_REQUIRED: '1' },
      stdio: 'inherit',
    });
    child.on('exit', (code) => resolve(code ?? 1));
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
    [url, '-Atc', `SELECT datname FROM pg_database WHERE datname LIKE 'sft_%_tpl_%' OR datname LIKE 'rt_tpl_%'`],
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
    run.log('info', 'dropping leftover template', { name });
    spawnSync('psql', [url, '-c', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`], {
      encoding: 'utf8',
    });
  }
}

async function runStage(stageName, files, n, timeoutMs) {
  const run = createRun({
    name: `pg-${stageName}`,
    logRoot: path.join(monorepoRoot, '.test-logs'),
  });
  const uninstall = run.installSignalHandlers();
  run.log('info', `stage start ${stageName}`, { files: files.length, concurrency: n, timeoutMs });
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
      runGroup(stageName, files, n),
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
    const code = await runStage('worker', lists.worker, n, STAGE_TIMEOUT_MS.worker);
    if (code !== 0) {
      console.error('pg-tests: worker group failed');
      failed = true;
    }
  } else {
    const parallelN = concurrency(Math.min(4, os.availableParallelism?.() ?? os.cpus().length));
    const parallelCode = await runStage('parallel', lists.parallel, parallelN, STAGE_TIMEOUT_MS.parallel);
    if (parallelCode !== 0) {
      console.error('pg-tests: parallel group failed');
      failed = true;
    }
    const serialCode = await runStage('serial', lists.serial, 1, STAGE_TIMEOUT_MS.serial);
    if (serialCode !== 0) {
      console.error('pg-tests: serial group failed');
      failed = true;
    }
  }
  process.exit(failed ? 1 : 0);
}

main();
