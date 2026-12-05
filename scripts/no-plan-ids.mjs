// Fails when a file carries a plan, phase, task, requirement or decision number.
// Usage: node scripts/no-plan-ids.mjs --root <folder>
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAllowed, listTextFiles, parseRoot, scanLines } from './lib/scan.mjs';

export const PLAN_ID_PATTERNS = [/\b[A-Z]{2,5}-\d{2}\b/, /\b[DR]-\d{1,3}\b/, /\b(?:phase|plan|task)[\s-]?\d+\b/i];

// Rule files are installed by copy, the commit config holds the example text its own rule rejects,
// and golden vectors and the alias folder are data and third-party files.
export const PLAN_ID_ALLOWED = [
  '.cursor/',
  'commitlint.config.cjs',
  'package-lock.json',
  'vectors/',
  'tools/ts6/',
  '.trail/',
];

/**
 * @param {string} root
 * @param {{ allowed?: string[] }} [options]
 */
export function findPlanIdViolations(root, { allowed = PLAN_ID_ALLOWED } = {}) {
  const files = listTextFiles(root).filter((file) => !isAllowed(file, allowed));
  return scanLines(root, files, (text) => {
    for (const pattern of PLAN_ID_PATTERNS) {
      const match = pattern.exec(text);
      if (match) return match[0];
    }
    return null;
  }).map((hit) => ({ file: hit.file, line: hit.line, text: hit.found }));
}

if (path.resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const root = parseRoot(process.argv);
  const violations = findPlanIdViolations(root);
  for (const item of violations) console.error(`plan or decision number "${item.text}" in ${item.file}:${item.line}`);
  if (violations.length > 0) process.exit(1);
  console.log(`plan-number check passed for ${root}`);
}
