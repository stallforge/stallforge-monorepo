#!/usr/bin/env node
// Fails when production code outside the allow-list mentions the raw SQLite store member used as the cutover anchor.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSourceFiles, readStripped } from './lib/route-scan.mjs';

const ALLOW = new Set([
  'src/cutover/engine.mjs',
  'src/cutover/recovery.mjs',
  'src/store/boot-connection.mjs',
  'src/store/retired-store.mjs',
  'src/store/boot-record.mjs',
  'src/kernel/assemble.mjs',
  'src/store/index.mjs',
  'src/store/sqlite-store.mjs',
  'src/store/migrate.mjs',
  'src/store/normalize.mjs',
  'src/store/errors.mjs',
  'src/store/portable.mjs',
  'src/store/lock-strategies.mjs',
  'src/database/active.mjs',
  'src/database/provider.mjs',
  'src/database/prepare.mjs',
  'src/ops/doctor.mjs',
  'src/commands/worker.mjs',
]);

// Mentions of the raw file handle that must stay behind the anchor wrapper after cutover.
const PATTERN = /\b(?:sqliteStore|rawSqlite|openSystemStore)\b/;

/**
 * @param {string} root
 */
export function checkWriters(root) {
  const violations = [];
  for (const file of listSourceFiles(root, 'src')) {
    if (ALLOW.has(file)) continue;
    const text = readStripped(root, file);
    if (PATTERN.test(text)) violations.push(`${file}: raw sqlite store member outside the allow-list`);
  }
  return { violations };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { violations } = checkWriters(root);
  if (violations.length > 0) {
    console.error(violations.join('\n'));
    process.exit(1);
  }
  console.log('check:writers ok');
}
