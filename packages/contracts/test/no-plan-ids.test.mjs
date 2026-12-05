import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPlanIdViolations } from '../../../scripts/no-plan-ids.mjs';

const monorepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function scratch(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-ids-'));
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, text);
  }
  return dir;
}

// Built from pieces so this file does not contain the forbidden shapes itself.
const decision = ['D', '-', '12'].join('');
const requirement = ['PLG', '-', '03'].join('');
const phaseWord = ['phase', ' ', '3'].join('');

test('the real monorepo carries no plan, phase, task, requirement or decision number', () => {
  assert.deepEqual(findPlanIdViolations(monorepoRoot), []);
});

for (const [label, text] of [
  ['a decision number', `// per ${decision}`],
  ['a requirement number', `// covers ${requirement}`],
  ['a phase reference', `// added in ${phaseWord}`],
]) {
  test(`negative control: ${label} is found`, () => {
    const dir = scratch({ 'packages/runtime/src/a.mjs': `${text}\n` });
    const violations = findPlanIdViolations(dir);
    assert.equal(violations.length, 1);
    assert.equal(violations[0].file, 'packages/runtime/src/a.mjs');
  });
}

test('ordinary hyphenated words and hash names are not flagged', () => {
  const dir = scratch({ 'packages/runtime/src/a.mjs': '// SHA-256 and UTF-8 and half-even and ISO-4217\n' });
  assert.deepEqual(findPlanIdViolations(dir), []);
});

test('the rules folder is skipped because it is installed by copy', () => {
  const dir = scratch({ '.cursor/rules/x.mdc': `see ${decision}\n` });
  assert.deepEqual(findPlanIdViolations(dir), []);
});
