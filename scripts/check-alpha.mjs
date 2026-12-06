#!/usr/bin/env node
// Phase-gate check for the invite-only alpha. Not part of everyday local CI.
// Usage: node scripts/check-alpha.mjs [--root <folder>]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAlpha } from './lib/alpha.mjs';
import { parseRoot } from './lib/scan.mjs';

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const failures = checkAlpha({ root });
  for (const line of failures) console.error(line);
  if (failures.length > 0) process.exit(1);
  console.log(`alpha check passed for ${root}`);
}
