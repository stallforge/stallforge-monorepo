#!/usr/bin/env node
/**
 * Runs `test:pg` (or --worker) one file at a time with live timing.
 * Usage: node tools/run-pg-tests-logged.mjs [--worker] [--from <substring>]
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const worker = args.includes('--worker');
const fromAt = args.indexOf('--from');
const from = fromAt >= 0 ? args[fromAt + 1] : null;
const logPath = path.resolve(process.env.TEST_PG_LOG ?? '/tmp/test-pg-live.log');

let files;
if (worker) {
  const listed = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--worker'], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  });
  if (listed.status !== 0) {
    process.stderr.write(listed.stderr || listed.stdout);
    process.exit(listed.status ?? 1);
  }
  files = listed.stdout.trim().split(/\s+/).filter(Boolean);
} else {
  const listed = spawnSync(process.execPath, ['tools/list-pg-tests.mjs', '--json'], {
    cwd: root,
    encoding: 'utf8',
    env: process.env,
  });
  if (listed.status !== 0) {
    process.stderr.write(listed.stderr || listed.stdout);
    process.exit(listed.status ?? 1);
  }
  const groups = JSON.parse(listed.stdout);
  // Parallel group first, then serial — same order as the main runner.
  files = [...groups.parallel, ...groups.serial];
}
if (from) {
  const at = files.findIndex((file) => file.includes(from));
  if (at < 0) {
    console.error(`--from ${from}: no matching file`);
    process.exit(2);
  }
  files = files.slice(at);
}

const startedAll = Date.now();
const fmt = (ms) => {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}s`;
};
const stamp = (msg) => {
  const line = `[${new Date().toISOString()} +${fmt(Date.now() - startedAll)}] ${msg}\n`;
  process.stdout.write(line);
  fs.appendFileSync(logPath, line);
};

fs.writeFileSync(logPath, '');
stamp(`run-pg-tests-logged files=${files.length} worker=${worker} log=${logPath}`);

let failed = 0;
let passedFiles = 0;
for (let i = 0; i < files.length; i += 1) {
  const file = files[i];
  const label = `${i + 1}/${files.length} ${file}`;
  const t0 = Date.now();
  stamp(`START ${label}`);
  const child = spawn(process.execPath, ['--test', '--test-concurrency=1', file], {
    cwd: root,
    env: { ...process.env, PG_REQUIRED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let pass = 0;
  let fail = 0;
  /** @param {Buffer} chunk */
  const onChunk = (chunk) => {
    const text = chunk.toString('utf8');
    fs.appendFileSync(logPath, text);
    process.stdout.write(text);
    for (const line of text.split('\n')) {
      if (line.startsWith('✔')) pass += 1;
      if (line.startsWith('✖') || line.startsWith('not ok')) fail += 1;
    }
  };
  child.stdout.on('data', (chunk) => onChunk(chunk));
  child.stderr.on('data', (chunk) => onChunk(chunk));
  const code = await new Promise((resolve) => child.on('exit', (value) => resolve(value ?? 1)));
  const ms = Date.now() - t0;
  if (code === 0) {
    passedFiles += 1;
    stamp(`PASS  ${label} in ${fmt(ms)} (asserts ✔${pass} ✖${fail})`);
  } else {
    failed += 1;
    stamp(`FAIL  ${label} in ${fmt(ms)} exit=${code} (asserts ✔${pass} ✖${fail})`);
  }
}

stamp(`DONE files_passed=${passedFiles}/${files.length} files_failed=${failed} total=${fmt(Date.now() - startedAll)}`);
process.exit(failed > 0 ? 1 : 0);
