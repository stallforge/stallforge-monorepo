#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDocs, loadDocsTree } from './lib/docs-check.mjs';

const report = process.argv.includes('--report');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsRoot = path.join(root, 'docs');
const failures = checkDocs(loadDocsTree(docsRoot), { docsRoot });

for (const line of failures) {
  console.log(line);
}

if (failures.length === 0) {
  console.log(report ? 'docs check: no failures' : 'docs check passed');
  process.exit(0);
}

if (report) {
  console.log(`docs check: ${failures.length} failure(s) (report mode)`);
  process.exit(0);
}

process.exit(1);
