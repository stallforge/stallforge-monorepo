#!/usr/bin/env node
// Checks every non-private workspace package tarball and publish metadata offline.
// Usage: node scripts/check-publish.mjs [--root <folder>] [--public]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkWorkspacePublish } from './lib/publish-check.mjs';
import { parseRoot } from './lib/scan.mjs';

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const publicMode = process.argv.includes('--public');
  const { packages, failures } = checkWorkspacePublish({ root, publicMode });
  for (const line of failures) console.error(line);
  if (failures.length > 0) process.exit(1);
  console.log(`publish check passed for ${packages.length} package(s)`);
}
