import assert from 'node:assert/strict';
import test from 'node:test';
import { TREE_MAX_BYTES } from '#contracts/admin/limits';
import { locateJsonPath, parseJsonText } from '../../src/admin-api/screens/line-index.mjs';

test('locateJsonPath finds a nested array value', () => {
  const text = '{\n  "children": [\n    { "component": "Text" }\n  ]\n}';
  const at = locateJsonPath(text, '/children/0/component');
  assert.equal(at.line, 3);
  // Points at the value start ("Text"), not the key.
  assert.equal(at.column, 20);
});

test('locateJsonPath counts CRLF lines correctly', () => {
  const text = '{\r\n  "title": "Hello"\r\n}';
  const at = locateJsonPath(text, '/title');
  assert.equal(at.line, 2);
  assert.equal(at.column, 12);
});

test('locateJsonPath ignores a leading BOM', () => {
  const text = `\uFEFF{\n  "a": 1\n}`;
  const at = locateJsonPath(text, '/a');
  assert.equal(at.line, 2);
  assert.equal(at.column, 8);
});

test('locateJsonPath handles escaped pointer characters in keys', () => {
  const text = '{\n  "a/b": true,\n  "c~d": false\n}';
  const slash = locateJsonPath(text, '/a~1b');
  assert.equal(slash.line, 2);
  assert.equal(slash.column, 10);
  const tilde = locateJsonPath(text, '/c~0d');
  assert.equal(tilde.line, 3);
  assert.equal(tilde.column, 10);
});

test('locateJsonPath falls back to the nearest ancestor for a missing member', () => {
  const text = '{\n  "props": {\n    "title": "Orders"\n  }\n}';
  const at = locateJsonPath(text, '/props/missing');
  assert.equal(at.line, 2);
  assert.equal(at.column, 12);
});

test('locateJsonPath finds the root object', () => {
  const text = '{\n  "component": "Page"\n}';
  const at = locateJsonPath(text, '');
  assert.equal(at.line, 1);
  assert.equal(at.column, 1);
});

test('parseJsonText returns the tree for a valid object', () => {
  const text = '{"component":"Page","props":{"title":"Hi"}}';
  const parsed = parseJsonText(text);
  assert.equal(parsed.tree.component, 'Page');
  assert.equal(parsed.problems, undefined);
});

test('parseJsonText refuses a syntax error with a position', () => {
  const text = '{\n  "a":\n';
  const parsed = parseJsonText(text);
  assert.ok(parsed.problems?.length >= 1);
  assert.equal(parsed.problems[0].path, '');
  assert.ok(parsed.problems[0].line >= 1);
  assert.match(parsed.problems[0].message, /invalid json/i);
});

test('parseJsonText refuses text over TREE_MAX_BYTES', () => {
  const parsed = parseJsonText(`{"k":"${'y'.repeat(TREE_MAX_BYTES)}"}`, { maxBytes: TREE_MAX_BYTES });
  assert.ok(parsed.problems?.length >= 1);
  assert.match(parsed.problems[0].message, /larger than/);
});

test('parseJsonText refuses a non-object root', () => {
  const parsed = parseJsonText('[1,2,3]');
  assert.ok(parsed.problems?.length >= 1);
  assert.match(parsed.problems[0].message, /object/i);
});
