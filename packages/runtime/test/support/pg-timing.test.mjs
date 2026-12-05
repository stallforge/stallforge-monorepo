import assert from 'node:assert/strict';
import { test } from 'node:test';
import { budgetFromMs, checkBudgets, parseTap } from '../../tools/pg-timing.mjs';

test('parseTap reads the summary counts from TAP text', () => {
  const text = ['ok 1 - a', '# tests 3', '# pass 2', '# fail 1', '# skipped 0', '# duration_ms 12'].join('\n');
  assert.deepEqual(parseTap(text), { tests: 3, pass: 2, fail: 1, skipped: 0 });
  assert.deepEqual(parseTap(''), { tests: 0, pass: 0, fail: 0, skipped: 0 });
});

test('checkBudgets reports missing, null and exceeded budgets', () => {
  const report = {
    files: [
      { file: 'a.mjs', ms: 1000 },
      { file: 'b.mjs', ms: 5000 },
    ],
  };
  const budgets = { unit: 'ms', factor: 1.5, files: { 'a.mjs': 1500, 'b.mjs': 1000, 'c.mjs': null } };
  const problems = checkBudgets(report, budgets);
  assert.ok(problems.some((p) => p.includes('c.mjs') && p.includes('not in the timing report')));
  assert.ok(problems.some((p) => p.includes('c.mjs') && p.includes('no budget')));
  assert.ok(problems.some((p) => p.includes('b.mjs') && p.includes('over budget')));
  assert.equal(checkBudgets({ files: [{ file: 'a.mjs', ms: 1000 }] }, { files: { 'a.mjs': 1500 } }).length, 0);
});

test('checkBudgets ignores files listed in skip', () => {
  const problems = checkBudgets(
    { files: [{ file: 'a.mjs', ms: 1000 }] },
    { skip: ['c.mjs'], files: { 'a.mjs': 1500, 'c.mjs': null } },
  );
  assert.equal(problems.length, 0);
});

test('budgetFromMs rounds up to whole seconds at 1.5x', () => {
  assert.equal(budgetFromMs(1000), 2000);
  assert.equal(budgetFromMs(1001), 2000);
  assert.equal(budgetFromMs(2000), 3000);
});
