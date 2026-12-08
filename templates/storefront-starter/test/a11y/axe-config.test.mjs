import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { assertRuleRan, axeOptions, describeViolations, runOptions, TAGS } from './axe-config.mjs';

test('the tags cover WCAG 2.0 to 2.2 level AA', () => {
  assert.deepEqual(runOptions().runOnly, { type: 'tag', values: [...TAGS] });
  assert.deepEqual(runOptions().rules['target-size'], { enabled: true });
  assert.deepEqual([...axeOptions().tags].sort(), ['wcag21a', 'wcag21aa', 'wcag22aa', 'wcag2a', 'wcag2aa']);
  assert.deepEqual([...TAGS].sort(), [...axeOptions().tags].sort());
});

test('target-size is enabled by name and no rule is disabled', () => {
  const { rules } = axeOptions();
  assert.deepEqual(rules['target-size'], { enabled: true });
  for (const [id, setting] of Object.entries(rules)) assert.notEqual(setting.enabled, false, id);
  const source = fs.readFileSync(new URL('./axe-config.mjs', import.meta.url), 'utf8');
  assert.equal(source.includes('enabled: false'), false);
  assert.equal(/disableRules|\.exclude\(/.test(source), false);
});

test('assertRuleRan accepts passes, violations and incomplete, and refuses inapplicable and absent', () => {
  for (const list of ['passes', 'violations', 'incomplete']) {
    assert.doesNotThrow(
      () => assertRuleRan({ [list]: [{ id: 'target-size' }], inapplicable: [] }, 'target-size'),
      list,
    );
  }
  assert.throws(
    () =>
      assertRuleRan(
        { passes: [], violations: [], incomplete: [], inapplicable: [{ id: 'target-size' }] },
        'target-size',
      ),
    /did not run/,
  );
  assert.throws(() => assertRuleRan({}, 'target-size'), /did not run/);
  assert.doesNotThrow(() => assertRuleRan({ passes: [{ id: 'other' }, { id: 'target-size' }] }, 'target-size'));
});

test('describeViolations names the rule, the impact, the targets and the help link', () => {
  const text = describeViolations({
    violations: [
      {
        id: 'target-size',
        impact: 'serious',
        helpUrl: 'https://dequeuniversity.example.test/target-size',
        nodes: [{ target: ['#a'] }, { target: ['nav', '.b'] }],
      },
    ],
  });
  assert.match(text, /target-size \(serious\): #a; nav \.b/);
  assert.match(text, /dequeuniversity/);
});
