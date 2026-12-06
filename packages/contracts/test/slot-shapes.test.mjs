import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';
import { lookup, stepReferences, subsetProblems, substitute } from '../src/slot-shapes/cases.mjs';
import { specToSchema } from '../src/slot-shapes/fields.mjs';
import { checkShape, compileShape, exampleOf, getShape, listShapes } from '../src/slot-shapes/index.mjs';
import { differences, renderSpec, writeFiles } from '../tools/slot-shapes-sync.mjs';

const Ajv2020 = AjvModule.default ?? AjvModule;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const accepts = (spec, value, mode = 'input') => new Ajv2020({ strict: true }).compile(specToSchema(spec, mode))(value);

test('notation: every base type accepts a good value and rejects a bad one', () => {
  const table = [
    ['string', 'a', 5],
    ['text', 'a', null],
    ['id', 'x', ''],
    ['key', 'a/b', ''],
    ['currency', 'USD', 'usd'],
    ['minor', '1000', '01'],
    ['decimal', '1.25', '1,5'],
    ['int', 3, 1.5],
    ['int:1:5', 5, 6],
    ['int:1', 1, 0],
    ['number', 1.5, '1.5'],
    ['bool', true, 'true'],
    ['time', '2026-01-01T00:00:00Z', '2026-01-01'],
    ['date', '2026-01-01', '2026-01-01T00:00:00Z'],
    ['b64', 'aGVsbG8=', 'a b'],
    ['obj', {}, []],
    ['map', { a: 'b' }, { a: 1 }],
    ['enum:a,b', 'a', 'c'],
    ['string|null', null, 5],
    ['int:0|null', null, -1],
    ['json', { a: 1 }, undefined],
  ];
  for (const [spec, good, bad] of table) {
    assert.equal(accepts(spec, good), true, `${spec} accepts ${JSON.stringify(good)}`);
    if (bad !== undefined) assert.equal(accepts(spec, bad), false, `${spec} rejects ${JSON.stringify(bad)}`);
  }
});

test('notation: nesting, lists, optional keys, strict input and open output, readable errors', () => {
  const spec = { a: 'id', 'b?': ['int'], c: { d: 'bool' } };
  assert.equal(accepts(spec, { a: 'x', b: [1], c: { d: true } }), true);
  assert.equal(accepts(spec, { c: { d: true } }), false);
  assert.equal(accepts(spec, { a: 'x', c: { d: true, extra: 1 } }), false);
  assert.equal(accepts(spec, { a: 'x', c: { d: true }, extra: 1 }, 'output'), true);
  assert.equal(accepts(spec, { c: { d: true } }, 'output'), false);
  for (const [bad, text] of [
    ['nonsense', /unknown field type/],
    ['int:a', /bad int bounds/],
    ['enum:', /enum needs values/],
    [['id', 'id'], /exactly one element/],
    [{ 'Bad Name': 'id' }, /snake_case/],
    [5, /field spec is a string/],
  ])
    assert.throws(() => specToSchema(bad, 'input'), text);
});

test('case helpers: substitution, lookup, references and partial matching', () => {
  const outputs = { first: { id: 'a1', list: [{ n: 7 }] } };
  assert.deepEqual(substitute({ x: { $step: 'first.id' }, y: [{ $step: 'first.list.0.n' }] }, outputs), {
    x: 'a1',
    y: [7],
  });
  assert.throws(() => lookup(outputs, 'nope.id'), /no earlier step is named "nope"/);
  assert.throws(() => lookup(outputs, 'first.zzz'), /"zzz" does not exist/);
  assert.deepEqual(stepReferences({ a: [{ $step: 'one.x' }], b: { $step: 'two.y' } }).sort(), ['one.x', 'two.y']);
  assert.deepEqual(subsetProblems({ a: 1, v: null }, { a: 1, v: null, b: 2 }), []);
  assert.equal(subsetProblems({ a: 1 }, { a: 2 }).length, 1);
  assert.equal(subsetProblems({ a: 1 }, {}).length, 1);
  assert.deepEqual(subsetProblems({ l: [{ n: 1 }] }, { l: [{ n: 1, m: 2 }] }), []);
  assert.equal(subsetProblems({ l: [1, 2] }, { l: [1] }).length, 1);
});

const SLOTS = [{ name: 'cache', contract_version: '0.2.0' }];
const base = () => ({
  format: 1,
  slot: 'cache',
  contract_version: '0.2.0',
  summary: 'A small valid shape for tests.',
  handlers: [
    { name: 'get', summary: 'Read a key.', input: { key: 'key' }, output: { found: 'bool' }, errors: ['bad_input'] },
  ],
  events: [],
  rules: ['A rule that is long enough to pass.'],
  cases: [
    {
      id: 'c1',
      summary: 'Reads a key.',
      steps: [{ handler: 'get', input: { key: 'a' }, expect: { output: { found: false } } }],
    },
  ],
});
const after = (mutate) => {
  const shape = base();
  mutate(shape);
  return checkShape(shape, { slots: SLOTS });
};

test('checkShape: the base shape is valid and each defect is found with a readable text', () => {
  assert.deepEqual(checkShape(base(), { slots: SLOTS }), []);
  const step = (expect) => ({ handler: 'get', input: { key: 'a' }, expect });
  const defects = [
    [(s) => (s.handlers[0].errors = ['nope']), 'error code "nope" is not in the closed list'],
    [(s) => (s.handlers[0].example = { input: { key: 5 }, output: { found: true } }), 'example input'],
    [(s) => (s.cases[0].steps[0].handler = 'zzz'), 'handler "zzz" is not declared'],
    [(s) => (s.cases[0].steps[0].input = { key: { $step: 'nope.x' } }), 'no earlier step is named "nope"'],
    [
      (s) =>
        (s.cases = [
          { id: 'c1', summary: 'Same id twice.', steps: [step({ error: 'bad_input' })] },
          { id: 'c1', summary: 'Same id twice.', steps: [step({ error: 'bad_input' })] },
        ]),
      'case id is used twice',
    ],
    [
      (s) => s.handlers.push({ ...structuredClone(s.handlers[0]), name: 'other' }),
      'other: is not exercised by any case',
    ],
    [(s) => (s.events = ['no.such_event']), 'is not in the event catalog'],
    [(s) => (s.contract_version = '0.3.0'), 'differs from the registry'],
    [(s) => (s.handlers[0].output = { 'found?': 'bool' }), 'needs at least one required field'],
    [(s) => (s.cases[0].steps[0].expect = { output: { nothing: true } }), 'is not an output field'],
    [(s) => (s.cases[0].steps[0].expect = { not_output: { nothing: true } }), 'is not an output field'],
    [
      (s) => (s.cases[0].steps[0].expect = { any_of: [{ output: { found: false } }, { error: 'not_found' }] }),
      "is not in the handler's error list",
    ],
    [(s) => (s.cases[0].steps[0].expect = { error: 'not_found' }), "is not in the handler's error list"],
    [(s) => (s.cases[0].steps = [step({ error: 'bad_input' })]), 'has no example'],
    [(s) => (s.hand_cases = ['ghost']), 'hand_cases names an unknown handler'],
    [(s) => (s.handlers[0].input = { key: 'wrong' }), 'unknown field type'],
  ];
  for (const [mutate, text] of defects) {
    const found = after(mutate);
    assert.ok(
      found.some((item) => item.includes(text)),
      `expected "${text}" in ${JSON.stringify(found)}`,
    );
    assert.ok(
      found.every((item) => item.startsWith('cache') || item.startsWith('shape file')),
      found.join('; '),
    );
  }
});

test('compileShape and exampleOf: input is strict, output requires its declared keys, a literal step is the example', () => {
  const shape = base();
  const handler = compileShape(shape).handler('get');
  assert.deepEqual(handler.inputProblems({ key: 'a' }), []);
  assert.ok(handler.inputProblems({ key: 'a', extra: 1 })[0].includes('unknown field "extra"'));
  assert.ok(handler.outputProblems({})[0].includes('missing "found"'));
  assert.deepEqual(handler.outputProblems({ found: true, more: 1 }), []);
  assert.equal(compileShape(shape).handler('nope'), null);
  assert.deepEqual(exampleOf(shape, shape.handlers[0]), { input: { key: 'a' }, output: { found: false } });
});

test('every shape file in the folder passes checkShape', () => {
  assert.ok(listShapes().length >= 1);
  for (const shape of listShapes()) assert.deepEqual(checkShape(shape), [], shape.slot);
});

test('the cache shape works end to end: registry handlers, generated spec, check mode', () => {
  const cache = getShape('cache');
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'slots.json'), 'utf8'));
  assert.deepEqual(registry.slots.find((slot) => slot.name === 'cache').handlers, ['get', 'set', 'delete', 'clear']);
  const spec = fs.readFileSync(path.join(root, 'specs/slot-cache.md'), 'utf8');
  for (const handler of cache.handlers) assert.ok(spec.includes(`\`${handler.name}\``), handler.name);
  assert.ok(spec.includes('## Examples') && spec.includes('## Plugin cases'));
  const run = spawnSync('node', ['tools/slot-shapes-sync.mjs', '--check', '--allow-missing'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
});

test('sync tool on a scratch folder: missing files are reported, written, then current; a hand edit is found', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shapes-'));
  fs.mkdirSync(path.join(dir, 'slot-shapes'));
  fs.mkdirSync(path.join(dir, 'specs'));
  fs.copyFileSync(path.join(root, 'slots.json'), path.join(dir, 'slots.json'));
  fs.copyFileSync(path.join(root, 'slot-shapes/cache.json'), path.join(dir, 'slot-shapes/cache.json'));
  const options = { allowMissing: true };
  fs.rmSync(path.join(dir, 'specs/slot-cache.md'), { force: true });
  assert.ok(differences(dir, options).some((item) => item.startsWith('specs/slot-cache.md: is missing')));
  assert.deepEqual(writeFiles(dir, options), []);
  assert.deepEqual(differences(dir, options), []);
  fs.appendFileSync(path.join(dir, 'specs/slot-cache.md'), 'edited by hand\n');
  assert.ok(differences(dir, options).some((item) => item.startsWith('specs/slot-cache.md: is out of date')));
  assert.ok(differences(dir, {}).some((item) => item.includes('there is no slot-shapes/')));
});

test('renderSpec names the mode, handlers, examples, rules and cases', () => {
  const slot = { name: 'cache', mode: 'exclusive', scope: null, built_in_default: 'in-process cache' };
  const text = renderSpec(base(), slot);
  for (const part of [
    '# Cache slot contract (version 0.2.0, experimental)',
    '`exclusive`',
    '| `get` |',
    '- `get`: input `{"key":"a"}`',
    '- A rule that is long enough to pass.',
    '- `c1`: Reads a key.',
  ])
    assert.ok(text.includes(part), part);
});
