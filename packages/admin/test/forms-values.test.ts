import assert from 'node:assert/strict';
import test from 'node:test';
import { describe, type FieldKind, type FormDescription } from '../src/forms/model.ts';
import {
  buildSaveBody,
  dirtyIds,
  formatJson,
  initialState,
  jsonErrorOffset,
  lineColumn,
  parseDuration,
  parseField,
  parseJson,
  rebase,
  setRaw,
  setSecret,
  valuesForRules,
} from '../src/forms/values.ts';
import { ANSWER } from './fixture.ts';

const desc = (over: Partial<typeof ANSWER> = {}): FormDescription => describe({ ...ANSWER, ...over });
const field = (d: FormDescription, id: string) => d.fields.find((f) => f.id === id)!;
const all = (d: FormDescription) => new Set(d.fields.map((f) => f.id));

// model: the schema and the UI schema become flat fields, and every one of the twelve kinds is reached
test('the fixture schema maps onto all twelve field kinds', () => {
  const d = desc();
  const kinds = new Map(d.fields.map((f) => [f.id, f.kind]));
  assert.deepEqual(Object.fromEntries(kinds), {
    mode: 'enum',
    timeout_ms: 'integer',
    note: 'string',
    endpoint: 'url',
    retry: 'duration',
    enabled: 'boolean',
    ratio: 'number',
    fee: 'money',
    tags: 'list',
    extra: 'json',
    api_key: 'secret',
    bio: 'text',
    webhook_url: 'string',
  });
  const reached = new Set<FieldKind>(d.fields.map((f) => f.kind));
  assert.equal(reached.size, 12);
});
test('an unknown widget falls back to the type default and warns once', () => {
  const warnings: string[] = [];
  describe(ANSWER, (m) => warnings.push(m));
  assert.deepEqual(warnings, ['Unknown widget "fancy"; using the type default.']);
});
test('fields sort by order and carry required, help, constraints and the secret flag', () => {
  const d = desc();
  assert.deepEqual(d.fields.map((f) => f.id).slice(0, 3), ['mode', 'timeout_ms', 'note']);
  assert.equal(field(d, 'mode').required, true);
  assert.equal(field(d, 'note').helpKey, 'acme.settings.note.help');
  assert.deepEqual(field(d, 'timeout_ms').constraints, { minimum: 100, maximum: 60000 });
  assert.equal(d.secretsSet.api_key, true);
  assert.equal(d.actions[0]!.needsSavedValues, true);
});
test('a oneOf property is marked unsupported', () => {
  const d = describe({
    ...ANSWER,
    schema: { type: 'object', properties: { x: { oneOf: [{ type: 'string' }, { type: 'integer' }] } } },
    ui_schema: {},
    values: {},
    secrets: {},
  });
  assert.equal(d.fields[0]!.unsupported, true);
});
// parsing, one case per kind
test('string, text and url pass through; boolean is a boolean', () => {
  const d = desc();
  for (const id of ['note', 'bio', 'endpoint'])
    assert.deepEqual(parseField(field(d, id), 'x y'), { ok: true, value: 'x y' });
  assert.deepEqual(parseField(field(d, 'enabled'), true), { ok: true, value: true });
});
test('integers parse without floating point loss and refuse the unsafe range', () => {
  const f = field(desc(), 'timeout_ms');
  assert.deepEqual(parseField(f, ' 5000 '), { ok: true, value: 5000 });
  assert.deepEqual(parseField(f, '9007199254740993'), { ok: false, reason: 'not_safe_integer' });
  assert.deepEqual(parseField(f, '1.5'), { ok: false, reason: 'not_an_integer' });
  assert.deepEqual(parseField(f, ''), { ok: true, value: null });
});
test('numbers accept a decimal and refuse text, and nothing is clamped to min or max', () => {
  assert.deepEqual(parseField(field(desc(), 'ratio'), '0.25'), { ok: true, value: 0.25 });
  assert.deepEqual(parseField(field(desc(), 'ratio'), '1e3'), { ok: false, reason: 'not_a_number' });
  assert.deepEqual(parseField(field(desc(), 'timeout_ms'), '1'), { ok: true, value: 1 }); // below the minimum: the server says so
  assert.deepEqual(parseField(field(desc(), 'timeout_ms'), '999999'), { ok: true, value: 999999 });
});
test('enum refuses a value that is not an option', () => {
  const f = field(desc(), 'mode');
  assert.deepEqual(parseField(f, 'live'), { ok: true, value: 'live' });
  assert.deepEqual(parseField(f, 'other'), { ok: false, reason: 'not_an_option' });
});
test('money goes through the minor-unit logic, both ways', () => {
  const f = field(desc(), 'fee');
  assert.deepEqual(parseField(f, '123.45'), { ok: true, value: 12345 });
  assert.deepEqual(parseField(f, '1.234'), { ok: false, reason: 'money_invalid' });
  assert.equal(initialState(desc()).raw.fee, '123.45');
});
test('durations take ISO-8601 or a number with a unit', () => {
  assert.equal(parseDuration('PT90S'), 'PT90S');
  assert.equal(parseDuration('90 seconds'), 'PT90S');
  assert.equal(parseDuration('2h'), 'PT2H');
  assert.equal(parseDuration('3 days'), 'P3D');
  assert.equal(parseDuration('soon'), null);
  assert.equal(parseDuration('P'), null);
  assert.deepEqual(parseField(field(desc(), 'retry'), 'soon'), { ok: false, reason: 'not_a_duration' });
});
test('a list keeps its items in order and checks typed items', () => {
  assert.deepEqual(parseField(field(desc(), 'tags'), ['b', 'a']), { ok: true, value: ['b', 'a'] });
  const numbers = describe({
    ...ANSWER,
    schema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'integer' } } } },
    ui_schema: {},
    values: {},
    secrets: {},
  }).fields[0]!;
  assert.deepEqual(parseField(numbers, ['1', '2']), { ok: true, value: [1, 2] });
  assert.deepEqual(parseField(numbers, ['1', 'x']), { ok: false, reason: 'list_item_invalid' });
});
test('json gives line and column, caps the size and formats', () => {
  const f = field(desc(), 'extra');
  assert.deepEqual(parseField(f, '{"a": 1}'), { ok: true, value: { a: 1 } });
  const bad = parseJson('{\n  "a": 1,\n  "b": }');
  assert.equal(bad.ok, false);
  assert.ok(!bad.ok && bad.line === 3 && typeof bad.column === 'number', JSON.stringify(bad));
  assert.deepEqual(parseJson('x'.repeat(65537)), { ok: false, reason: 'json_too_large' });
  assert.deepEqual(formatJson('{"a":1}'), { ok: true, text: '{\n  "a": 1\n}' });
});
// state and the save body
test('a pristine form has no dirty field and sends nothing', () => {
  const d = desc();
  const s = initialState(d);
  assert.deepEqual(dirtyIds(d, s), []);
  const r = buildSaveBody(d, s, all(d));
  assert.deepEqual(r.ok && r.body, { values: {}, secrets: {}, expected_version: 'v1:aaaa' });
});
test('only changed fields are sent, typed, with the loaded version', () => {
  const d = desc();
  const s = setRaw(setRaw(initialState(d), 'note', 'changed'), 'timeout_ms', '7000');
  const r = buildSaveBody(d, s, all(d));
  assert.deepEqual(r.ok && r.body.values, { note: 'changed', timeout_ms: 7000 });
});
test('an untouched secret is absent from the body; a typed one is sent; a cleared one sends null', () => {
  const d = desc();
  const body = (s: ReturnType<typeof initialState>) => {
    const r = buildSaveBody(d, s, all(d));
    return r.ok ? r.body.secrets : null;
  };
  assert.deepEqual(body(initialState(d)), {});
  assert.deepEqual(body(setSecret(initialState(d), 'api_key', { mode: 'replace', text: '' })), {}); // opened Replace and typed nothing
  assert.deepEqual(body(setSecret(initialState(d), 'api_key', { mode: 'replace', text: 'sk_new' })), {
    api_key: 'sk_new',
  });
  assert.deepEqual(body(setSecret(initialState(d), 'api_key', { mode: 'clear' })), { api_key: null });
});
test('the state never holds a stored secret value', () => {
  const d = describe({ ...ANSWER, values: { ...(ANSWER.values as object), api_key: 'sk_leaked' } });
  assert.ok(!JSON.stringify(initialState(d)).includes('sk_leaked'));
});
test('a hidden field is not sent, keeps its edit in state, and is sent again when it shows', () => {
  const d = desc();
  let s = setRaw(initialState(d), 'timeout_ms', '8000');
  const hidden = new Set(all(d));
  hidden.delete('timeout_ms');
  assert.deepEqual((buildSaveBody(d, s, hidden) as { body: { values: object } }).body.values, {});
  assert.equal(s.raw.timeout_ms, '8000');
  assert.deepEqual((buildSaveBody(d, s, all(d)) as { body: { values: object } }).body.values, { timeout_ms: 8000 });
  s = setRaw(s, 'mode', 'test');
  assert.equal(valuesForRules(d, s).mode, 'test');
});
test('a value that does not parse stops the save with a problem on its field', () => {
  const d = desc();
  const r = buildSaveBody(d, setRaw(initialState(d), 'timeout_ms', 'abc'), all(d));
  assert.deepEqual(!r.ok && r.problems, [{ field: 'timeout_ms', reason: 'not_an_integer' }]);
});
test("rebase keeps the member's edits and takes the server value everywhere else", () => {
  const d = desc();
  const s = setRaw(initialState(d), 'note', 'mine');
  const fresh = describe({
    ...ANSWER,
    version: 'v1:bbbb',
    values: { ...(ANSWER.values as object), note: 'theirs', timeout_ms: 9000 },
  });
  const r = rebase(d, s, fresh);
  assert.equal(r.raw.note, 'mine');
  assert.equal(r.raw.timeout_ms, '9000');
  assert.deepEqual(dirtyIds(fresh, r), ['note']);
});

test('the JSON error locator agrees with JSON.parse and points at the first bad character', () => {
  assert.equal(jsonErrorOffset('{"a": [1, 2]}'), null);
  assert.equal(jsonErrorOffset('{"a": }'), 6);
  assert.equal(jsonErrorOffset('[1,]'), 3);
  assert.equal(jsonErrorOffset('{"a": 1'), 7); // ends early: the offset is the end of the text
  assert.deepEqual(lineColumn('ab\ncd\nef', 7), { line: 3, column: 2 });
  const docs = ['{"a":[1,2.5e-3,{"b":null}],"c":"x\\n\\u00e9","d":true}', '[]', '"s"', '-0.5', '[1,[2,[3]]]'];
  const pieces = ['', '{', '}', '[', ']', ',', ':', '"', '\\', 'x', '1', '-', '.', 'e', ' ', '\n'];
  let seed = 7;
  const pick = (m: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % m;
  };
  for (let k = 0; k < 3000; k += 1) {
    let text = docs[pick(docs.length)]!;
    for (let m = pick(3) + 1; m > 0; m -= 1) {
      const at = pick(text.length + 1);
      text = pick(2)
        ? text.slice(0, at) + pieces[pick(pieces.length)]! + text.slice(at)
        : text.slice(0, at) + text.slice(at + 1);
    }
    let valid = true;
    try {
      JSON.parse(text);
    } catch {
      valid = false;
    }
    assert.equal(jsonErrorOffset(text) === null, valid, JSON.stringify(text));
  }
});
