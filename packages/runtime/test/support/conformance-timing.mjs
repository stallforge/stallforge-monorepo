// Optional per-phase timers for conformance create/close profiling (CONFORMANCE_TIMING=1).
import fs from 'node:fs';
import path from 'node:path';

const RESULTS = path.resolve('test-results/create-phases.json');

export function createPhaseTimer() {
  const enabled = process.env.CONFORMANCE_TIMING === '1';
  const rows = [];
  return {
    async time(phase, fn) {
      if (!enabled) return await fn();
      const started = Date.now();
      try {
        return await fn();
      } finally {
        const ms = Date.now() - started;
        rows.push({ phase, ms });
        process.stderr.write(`conformance-timing-phase ${phase} ${ms}\n`);
      }
    },
    flush() {
      if (!enabled || rows.length === 0) return;
      fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
      let existing = [];
      try {
        existing = JSON.parse(fs.readFileSync(RESULTS, 'utf8'));
      } catch {
        existing = [];
      }
      if (!Array.isArray(existing)) existing = [];
      existing.push(...rows);
      fs.writeFileSync(RESULTS, `${JSON.stringify(existing, null, 2)}\n`);
      rows.length = 0;
    },
  };
}
