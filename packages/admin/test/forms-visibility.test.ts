import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePredicate, predicateVectors as vectors } from '../src/brand/predicate.ts';
import { describe } from '../src/forms/model.ts';
import { buildSaveBody, initialState, setRaw, valuesForRules } from '../src/forms/values.ts';
import { isVisible, visibleFields, visibleIds } from '../src/forms/visibility.ts';
import { ANSWER } from './fixture.ts';

// VERIFY: the vector entries are { name, predicate?, values, visible } and a case that must throw carries `throws: true`; adjust to the shipped file.
type Vector = {
  name: string;
  predicate?: unknown;
  values: Record<string, unknown>;
  visible?: boolean;
  throws?: boolean | string;
};
const CASES = (vectors as { cases: Vector[] }).cases;

test('the admin gives the shared answer for every vector, and none is skipped', () => {
  let ran = 0;
  for (const c of CASES) {
    if (c.throws) {
      assert.throws(() => evaluatePredicate(c.predicate, c.values), c.name); // the interpreter refuses ...
      assert.equal(isVisible({ visibleWhen: c.predicate }, c.values), false, c.name); // ... and the form hides the field without throwing
    } else {
      assert.equal(isVisible({ visibleWhen: c.predicate }, c.values), c.visible, c.name);
    }
    ran += 1;
  }
  assert.equal(ran, CASES.length);
  assert.ok(CASES.length > 0);
});
test('a field with no rule is always visible and a missing referenced field hides it', () => {
  assert.equal(isVisible({}, {}), true);
  assert.equal(isVisible({ visibleWhen: { equals: { field: 'nope', value: 1 } } }, {}), false);
});
test('a rule that refers to itself or loops through another field cannot hang or throw', () => {
  const fields = [
    { id: 'a', visibleWhen: { notEmpty: { field: 'b' } } },
    { id: 'b', visibleWhen: { notEmpty: { field: 'a' } } },
  ];
  assert.deepEqual(
    visibleFields(fields, { a: '', b: '' }).map((f) => f.id),
    [],
  );
  assert.deepEqual(
    visibleFields(fields, { a: 'x', b: 'y' }).map((f) => f.id),
    ['a', 'b'],
  );
});
test('the fixture form hides the timeout until the mode is live, using the typed values', () => {
  const d = describe(ANSWER);
  let s = initialState(d);
  assert.ok(visibleIds(d.fields, valuesForRules(d, s)).has('timeout_ms'));
  s = setRaw(s, 'mode', 'test');
  assert.ok(!visibleIds(d.fields, valuesForRules(d, s)).has('timeout_ms'));
});
test('a field that hides and shows again keeps what was typed, and is not sent while hidden', () => {
  const d = describe(ANSWER);
  let s = setRaw(initialState(d), 'timeout_ms', '8000');
  s = setRaw(s, 'mode', 'test');
  const hiddenBody = buildSaveBody(d, s, visibleIds(d.fields, valuesForRules(d, s)));
  assert.deepEqual(hiddenBody.ok && hiddenBody.body.values, { mode: 'test' });
  s = setRaw(s, 'mode', 'live');
  const shownBody = buildSaveBody(d, s, visibleIds(d.fields, valuesForRules(d, s)));
  assert.deepEqual(shownBody.ok && shownBody.body.values, { timeout_ms: 8000 });
});
test('a required field that is hidden never blocks the save body', () => {
  const d = describe({
    ...ANSWER,
    schema: { type: 'object', required: ['x'], properties: { x: { type: 'integer' }, y: { type: 'string' } } },
    ui_schema: { x: { visibleWhen: { equals: { field: 'y', value: 'show' } } } },
    values: {},
    secrets: {},
  });
  const s = initialState(d);
  const r = buildSaveBody(d, s, visibleIds(d.fields, valuesForRules(d, s)));
  assert.equal(r.ok, true);
});
test('the form source never evaluates text as code', async () => {
  const fs = await import('node:fs');
  for (const f of ['model', 'values', 'visibility', 'errors', 'save-machine']) {
    const code = fs
      .readFileSync(new URL(`../src/forms/${f}.ts`, import.meta.url), 'utf8')
      .split('\n')
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .join('\n');
    assert.equal(/\beval\s*\(|new Function\b/.test(code), false, f);
  }
});
