#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatGateSummary, runPhaseGate } from './lib/phase-gate.mjs';

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const outcome = runPhaseGate({
    cwd: repoRoot,
    onStepStart: (step) => {
      process.stderr.write(`running ${step.name}...\n`);
    },
    onStepFinish: (result) => {
      if (result.status === 'FAIL' && result.output) {
        const tail = result.output.split(/\r?\n/).slice(-40).join('\n');
        process.stderr.write(`\n--- ${result.name} failure output ---\n${tail}\n---\n`);
      }
    },
  });

  for (const line of formatGateSummary(outcome)) {
    console.log(line);
  }
  process.exit(outcome.exitCode);
}
