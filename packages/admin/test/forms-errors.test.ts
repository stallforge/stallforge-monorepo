import assert from 'node:assert/strict';
import test from 'node:test';
import {
  errorsOf,
  fieldOf,
  mapLocalProblems,
  mapServerErrors,
  messageFor,
  type Translate,
} from '../src/forms/errors.ts';

// A tiny pack: `has` says which keys exist, `t` fills {params}. The real ones come from the i18n store.
const PACK: Record<string, string> = {
  'settings.error.maximum': 'Must be at most {limit}.',
  'settings.error.required': 'This is required.',
  'settings.error.invalid': 'This value is not valid.',
  'acme.settings.error.pattern': 'Plugin wide pattern text.',
  'acme.settings.note.error.maxLength': 'Note is too long (plugin text).',
  'settings.local.not_an_integer': 'Enter a whole number.',
  'settings.local.json_invalid': 'Line {line}, column {column}: not valid JSON.',
};
const tr: Translate = {
  has: (k) => k in PACK,
  t: (k, p = {}) => (PACK[k] ?? `[[${k}]]`).replace(/\{(\w+)\}/g, (_, n) => String(p[n] ?? '')),
};
const LABELS = { mode: 'Mode', timeout_ms: 'Timeout', note: 'Note', tags: 'Tags', api_key: 'API key' };

test('errorsOf reads a top-level list and a list under error.details, and drops bad entries', () => {
  const a = { path: '/note', code: 'maxLength', params: { limit: 40 }, message: 'x' };
  assert.deepEqual(errorsOf({ errors: [a] }), [a]);
  assert.deepEqual(errorsOf({ error: { code: 'bad_input', details: { errors: [a] } } }), [a]);
  assert.deepEqual(errorsOf({ errors: [a, null, 'x', { path: 1, code: 'x' }, { path: '/x' }] }), [a]);
  assert.deepEqual(errorsOf(null), []);
  assert.deepEqual(errorsOf('html'), []);
});
test('fieldOf turns a pointer into a dotted path and unescapes it', () => {
  assert.equal(fieldOf({ path: '/timeout_ms', code: 'maximum' }), 'timeout_ms');
  assert.equal(fieldOf({ path: '/tags/3', code: 'maxLength' }), 'tags.3');
  assert.equal(fieldOf({ path: '/a~1b', code: 'type' }), 'a/b');
  assert.equal(fieldOf({ path: '', code: 'required', params: { missingProperty: 'api_key' } }), 'api_key');
  assert.equal(fieldOf({ path: '/', code: 'required', params: { missingProperty: 'mode' } }), 'mode');
});
test('the message comes from the plugin field key, then the plugin key, then the core key', () => {
  assert.equal(messageFor({ path: '/note', code: 'maxLength' }, 'note', 'acme', tr), 'Note is too long (plugin text).');
  assert.equal(messageFor({ path: '/mode', code: 'pattern' }, 'mode', 'acme', tr), 'Plugin wide pattern text.');
  assert.equal(
    messageFor({ path: '/timeout_ms', code: 'maximum', params: { limit: 60000 } }, 'timeout_ms', 'acme', tr),
    'Must be at most 60000.',
  );
});
test('with no key anywhere the generic line is used, never the raw code or a missing-key marker', () => {
  assert.equal(messageFor({ path: '/mode', code: 'enum' }, 'mode', 'acme', tr), 'This value is not valid.');
});
test('params that are not text or numbers are ignored', () => {
  assert.equal(
    messageFor({ path: '/t', code: 'maximum', params: { limit: { nested: true } } }, 't', 'acme', tr),
    'Must be at most .',
  );
});
test('errors attach to their fields and to the summary in form order', () => {
  const r = mapServerErrors(
    [
      { path: '/note', code: 'maxLength' },
      { path: '/timeout_ms', code: 'maximum', params: { limit: 60000 } },
    ],
    LABELS,
    'acme',
    tr,
  );
  assert.deepEqual(r.byField, { note: ['Note is too long (plugin text).'], timeout_ms: ['Must be at most 60000.'] });
  assert.deepEqual(
    r.summary.map((e) => [e.label, e.id]),
    [
      ['Timeout', 'field-timeout_ms'],
      ['Note', 'field-note'],
    ],
  );
  assert.deepEqual(r.general, []);
});
test('a list row error keeps the index path and gives the summary a one-based row', () => {
  const r = mapServerErrors([{ path: '/tags/2', code: 'required' }], LABELS, 'acme', tr);
  assert.deepEqual(r.byField, { 'tags.2': ['This is required.'] });
  assert.equal(r.summary[0]!.row, 3);
  assert.equal(r.summary[0]!.label, 'Tags');
});
test('an error for a key the form does not have is kept as a general message, not dropped', () => {
  const r = mapServerErrors(
    [
      { path: '/ghost', code: 'additionalProperties' },
      { path: '', code: 'type' },
    ],
    LABELS,
    'acme',
    tr,
  );
  assert.equal(r.general.length, 2);
  assert.deepEqual(r.byField, {});
});
test('a missing required secret lands on the secret field', () => {
  const r = mapServerErrors(
    [{ path: '', code: 'required', params: { missingProperty: 'api_key' } }],
    LABELS,
    'acme',
    tr,
  );
  assert.deepEqual(Object.keys(r.byField), ['api_key']);
});
test('local problems read from the settings.local keys, with line and column for JSON', () => {
  const r = mapLocalProblems(
    [
      { field: 'timeout_ms', reason: 'not_an_integer' },
      { field: 'note', reason: 'json_invalid', line: 3, column: 9 },
    ],
    LABELS,
    tr,
  );
  assert.deepEqual(r.byField, { timeout_ms: ['Enter a whole number.'], note: ['Line 3, column 9: not valid JSON.'] });
  assert.equal(r.summary.length, 2);
});
