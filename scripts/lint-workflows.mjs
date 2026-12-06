#!/usr/bin/env node
// Runs actionlint and zizmor over release.yml and pages.yml (or explicit file arguments).
// Exit codes: 0 clean, 1 lint findings, 2 either tool is not installed (NOT RUN).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintWorkflows } from './lib/workflow-lint.mjs';

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = process.argv.slice(2);
  const files = args.length > 0 ? args : undefined;
  const result = lintWorkflows({
    files,
    cwd: args.length > 0 ? process.cwd() : repoRoot,
  });

  for (const line of result.outputs) console.log(line);
  for (const line of result.notRun) console.error(line);
  for (const line of result.errors) console.error(line);

  if (result.exitCode === 0) {
    console.log(`workflows lint passed: ${result.files.join(', ')}`);
  }
  process.exit(result.exitCode);
}
