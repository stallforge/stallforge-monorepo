#!/usr/bin/env node
/**
 * Appends a slowest-files table and failure hints to GITHUB_STEP_SUMMARY (or a file).
 * Exits 0 even when the timing file is missing so a crash still yields a readable note.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const summaryPath = process.env.GITHUB_STEP_SUMMARY || path.join(root, 'test-results/pg-summary.md');
const timingPath = path.join(root, 'test-results/pg-timing.json');
const failuresPath = path.join(root, 'test-results/pg-failures.log');
const retriesPath = path.join(root, 'test-results/pg-retries.json');

function write(line) {
  fs.mkdirSync(path.dirname(summaryPath), { recursive: true });
  fs.appendFileSync(summaryPath, `${line}\n`);
}

function main() {
  if (!fs.existsSync(timingPath)) {
    write('### PostgreSQL shard summary');
    write('');
    write('no timing file written');
    process.exit(0);
  }

  let timing;
  try {
    timing = JSON.parse(fs.readFileSync(timingPath, 'utf8'));
  } catch (error) {
    write('### PostgreSQL shard summary');
    write('');
    const message = error instanceof Error ? error.message : String(error);
    write(`timing file unreadable: ${message}`);
    process.exit(0);
  }

  const files = Array.isArray(timing.files) ? [...timing.files] : [];
  files.sort((a, b) => (b.ms ?? 0) - (a.ms ?? 0));
  const slowest = files.slice(0, 10);
  const totalSeconds = ((timing.totalMs ?? files.reduce((sum, f) => sum + (f.ms ?? 0), 0)) / 1000).toFixed(1);

  write('### PostgreSQL shard summary');
  write('');
  if (timing.shard) write(`Shard: \`${timing.shard}\``);
  write(`Total: ${totalSeconds}s across ${files.length} file(s)`);
  write('');
  write('| File | Seconds | Status |');
  write('| --- | ---: | --- |');
  for (const entry of slowest) {
    const seconds = ((entry.ms ?? 0) / 1000).toFixed(1);
    write(`| \`${entry.file}\` | ${seconds} | ${entry.status ?? (entry.code === 0 ? 'passed' : 'failed')} |`);
  }

  const failed = files.filter((entry) => entry.code && entry.code !== 0);
  if (failed.length > 0) {
    write('');
    write('#### Failed files');
    let failureText = '';
    if (fs.existsSync(failuresPath)) failureText = fs.readFileSync(failuresPath, 'utf8');
    for (const entry of failed) {
      write(`- \`${entry.file}\``);
      const marker = `===== ${entry.file} =====`;
      const at = failureText.indexOf(marker);
      if (at >= 0) {
        const slice = failureText.slice(at, at + 800);
        const assertLine = slice.split('\n').find((line) => /Error|AssertionError|not ok|fail/i.test(line));
        if (assertLine) write(`  - ${assertLine.trim().slice(0, 200)}`);
      }
    }
  }

  if (fs.existsSync(retriesPath)) {
    try {
      const retries = JSON.parse(fs.readFileSync(retriesPath, 'utf8'));
      if (Array.isArray(retries) && retries.length > 0) {
        write('');
        write('#### Retries');
        for (const entry of retries) write(`- ${entry.notice || entry.file}`);
      }
    } catch {
      // ignore
    }
  }

  process.exit(0);
}

main();
