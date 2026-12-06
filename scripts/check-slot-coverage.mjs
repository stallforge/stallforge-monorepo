#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRoot } from './lib/scan.mjs';
import { checkSlotCoverage } from './lib/slot-coverage.mjs';

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const report = checkSlotCoverage(root);
  for (const entry of report.alpha) {
    console.log(
      `alpha slot ${entry.slot}: suite=${entry.suitePresent ? 'yes' : 'no'} tested=[${entry.tested.join(', ')}]`,
    );
  }
  if (!report.ok) {
    for (const line of report.failures) console.error(line);
    process.exit(1);
  }
  console.log(`slot coverage check passed (${report.alpha.length} alpha slots, ${report.other.length} other slots)`);
}
