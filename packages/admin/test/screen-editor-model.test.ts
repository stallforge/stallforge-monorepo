import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canEdit,
  caretFor,
  type EditorEvent,
  type EditorState,
  formatJson,
  gutterNumbers,
  initialEditor,
  lineStart,
  newestFirst,
  nextProblem,
  positionAt,
  reduce,
  sizeProblem,
} from '../src/pages/screen-editor/model.ts';

const run = (state: EditorState, ...events: EditorEvent[]) => events.reduce(reduce, state);
const start = () => initialEditor('{"a":1}', 4, false);

test('an edit makes the draft dirty and returning to the saved text makes it clean again', () => {
  const dirty = run(start(), { type: 'edit', text: '{"a":2}' });
  assert.equal(dirty.status, 'dirty');
  assert.equal(reduce(dirty, { type: 'edit', text: '{"a":1}' }).status, 'clean');
});
test('validation with problems is invalid and without problems returns to dirty', () => {
  const problem = { path: '/x', line: 7, column: 3, message: 'Marquee is not an available component.' };
  const invalid = run(
    start(),
    { type: 'edit', text: 'x' },
    { type: 'validate' },
    { type: 'validated', problems: [problem] },
  );
  assert.equal(invalid.status, 'invalid');
  assert.equal(reduce(invalid, { type: 'validated', problems: [] }).status, 'dirty');
});
test('a save moves through saving to clean and keeps the new revision', () => {
  const saved = run(start(), { type: 'edit', text: 'y' }, { type: 'save' }, { type: 'saved', revision: 5 });
  assert.deepEqual([saved.status, saved.revision, saved.savedText], ['clean', 5, 'y']);
});
test('a save is ignored when nothing changed', () => assert.equal(reduce(start(), { type: 'save' }).status, 'clean'));
test('a stale revision opens a conflict that keeps both texts', () => {
  const state = run(
    start(),
    { type: 'edit', text: 'mine' },
    { type: 'save' },
    { type: 'save-conflict', serverText: 'theirs', serverRevision: 9 },
  );
  assert.equal(state.status, 'conflict');
  assert.deepEqual(state.server, { text: 'theirs', revision: 9 });
  assert.equal(state.text, 'mine');
});
test('keep mine needs a second confirmation and then adopts the server revision', () => {
  const conflict = run(
    start(),
    { type: 'edit', text: 'mine' },
    { type: 'save' },
    { type: 'save-conflict', serverText: 'theirs', serverRevision: 9 },
  );
  const armed = reduce(conflict, { type: 'keep-mine' });
  assert.equal(armed.status, 'conflict');
  assert.equal(armed.keepMineArmed, true);
  const kept = reduce(armed, { type: 'keep-mine' });
  assert.deepEqual([kept.status, kept.revision, kept.text], ['dirty', 9, 'mine']);
});
test('use theirs replaces the text and the saved baseline', () => {
  const conflict = run(
    start(),
    { type: 'edit', text: 'mine' },
    { type: 'save' },
    { type: 'save-conflict', serverText: 'theirs', serverRevision: 9 },
  );
  const theirs = reduce(conflict, { type: 'use-theirs' });
  assert.deepEqual([theirs.status, theirs.text, theirs.savedText, theirs.revision], ['clean', 'theirs', 'theirs', 9]);
});
test('publish only starts from a saved draft with no problems', () => {
  assert.equal(reduce(start(), { type: 'publish' }).status, 'publishing');
  assert.equal(reduce(run(start(), { type: 'edit', text: 'z' }), { type: 'publish' }).status, 'dirty');
  assert.equal(run(start(), { type: 'publish' }, { type: 'published', version: 4 }).publishedVersion, 4);
});
test('restore fills the draft and never publishes', () => {
  const restored = run(start(), { type: 'restore' }, { type: 'restored', text: 'old tree', revision: 6 });
  assert.deepEqual(
    [restored.status, restored.text, restored.revision, restored.publishedVersion],
    ['clean', 'old tree', 6, null],
  );
});
test('a failed request returns to the right resting state', () => {
  assert.equal(run(start(), { type: 'edit', text: 'q' }, { type: 'save' }, { type: 'failed' }).status, 'dirty');
});
test('edits are ignored while a write is in flight', () => {
  assert.equal(run(start(), { type: 'edit', text: 'q' }, { type: 'save' }, { type: 'edit', text: 'r' }).text, 'q');
});
test('a read-only editor ignores every write event', () => {
  const ro = initialEditor('x', 1, true);
  for (const type of ['save', 'publish', 'restore'] as const) assert.equal(reduce(ro, { type }), ro);
  assert.equal(reduce(ro, { type: 'edit', text: 'y' }), ro);
});
test('line starts count from one and return null past the end', () => {
  assert.equal(lineStart('a\nbb\nccc', 1), 0);
  assert.equal(lineStart('a\nbb\nccc', 3), 5);
  assert.equal(lineStart('a\nbb\nccc', 4), null);
  assert.equal(lineStart('a', 0), null);
});
test('caret math counts columns in code points, so an emoji and an accent do not shift the caret', () => {
  const text = '{\n  "title": "café \u{1F600} x"\n}';
  const column = [...'  "title": "café \u{1F600} '].length + 1;
  const offset = caretFor(text, 2, column)!;
  assert.equal(text[offset], 'x');
  assert.deepEqual(positionAt(text, offset), { line: 2, column });
});
test('caretFor returns null for a missing line and clamps a long column to the line end', () => {
  assert.equal(caretFor('ab', 2, 1), null);
  assert.equal(caretFor('ab\ncd', 1, 99), 2);
});
test('the gutter has one number per line and the size check counts bytes, not characters', () => {
  assert.deepEqual(gutterNumbers('a\nb\n'), [1, 2, 3]);
  assert.deepEqual(sizeProblem('éé', 3), { bytes: 4, over: true });
});
test('format returns pretty text for valid JSON and ok false otherwise', () => {
  assert.deepEqual(formatJson('{"a":[1,2]}'), { ok: true, text: '{\n  "a": [\n    1,\n    2\n  ]\n}\n' });
  assert.deepEqual(formatJson('{"a":'), { ok: false });
});
test('versions are listed newest first without changing the input', () => {
  const input = [1, 3, 2].map((version) => ({
    version,
    published_at: '',
    published_by: '',
    note: null,
    restored_from: null,
  }));
  assert.deepEqual(
    newestFirst(input).map((v) => v.version),
    [3, 2, 1],
  );
  assert.deepEqual(
    input.map((v) => v.version),
    [1, 3, 2],
  );
});
test('a plugin tree is never editable and an admin tree needs the write permission', () => {
  assert.equal(canEdit('plugin', new Set(['screen:write'])), false);
  assert.equal(canEdit('admin', new Set(['screen:read'])), false);
  assert.equal(canEdit('admin', new Set(['screen:write'])), true);
});
test('next problem wraps around', () => {
  const p = [1, 2, 3].map((line) => ({ path: '', line, column: 1, message: '' }));
  assert.equal(nextProblem([], null), null);
  assert.deepEqual(
    [null, 0, 1, 2].map((c) => nextProblem(p, c)),
    [0, 1, 2, 0],
  );
});
