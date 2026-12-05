#!/usr/bin/env node
// Makes or drops a postgres-active scratch instance for the previous-release read-path suite.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { envName } from '../src/config/index.mjs';

async function prepare({ out }) {
  const { makeCommerceInstance, ownerQuery } = await import('../test/worker/helpers.mjs');
  const hooks = [];
  const t = { after: (fn) => hooks.push(fn) };
  const instance = await makeCommerceInstance(t);
  void ownerQuery;
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const envFile = path.join(out, 'env');
  const lines = [
    `${envName('MASTER_KEY')}=${instance.masterKey}`,
    `${envName('DATA_DIR')}=${instance.dataDir}`,
    `PG_PLUGIN_BUNDLE=${process.env.PG_PLUGIN_BUNDLE ?? ''}`,
    `PG_TEST_URL=${process.env.PG_TEST_URL ?? ''}`,
  ];
  fs.writeFileSync(envFile, `${lines.join('\n')}\n`, { mode: 0o600 });
  fs.writeFileSync(
    path.join(out, 'cleanup.json'),
    `${JSON.stringify({ hooks: hooks.length, dataDir: instance.dataDir })}\n`,
  );
  // Keep hooks for --drop by storing a small runner script reference via the env folder.
  globalThis.__n1_hooks ??= new Map();
  globalThis.__n1_hooks.set(envFile, hooks);
  process.stdout.write(`${JSON.stringify({ env_file: envFile })}\n`);
  return 0;
}

async function drop(envFile) {
  const hooks = globalThis.__n1_hooks?.get(envFile) ?? [];
  for (const fn of [...hooks].reverse()) {
    try {
      await fn();
    } catch {
      /* best-effort */
    }
  }
  globalThis.__n1_hooks?.delete(envFile);
  const dir = path.dirname(envFile);
  fs.rmSync(dir, { recursive: true, force: true });
  return 0;
}

async function main(argv = process.argv.slice(2)) {
  const outIdx = argv.indexOf('--out');
  const dropIdx = argv.indexOf('--drop');
  if (outIdx >= 0) return prepare({ out: argv[outIdx + 1] });
  if (dropIdx >= 0) return drop(argv[dropIdx + 1]);
  process.stderr.write('usage: node tools/n1-prepare.mjs --out <dir> | --drop <env_file>\n');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
