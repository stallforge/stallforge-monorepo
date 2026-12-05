import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatFinding, SCAN_RULES, SDK_PACKAGE, scan } from '../src/scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rules = (source, options) =>
  scan(source, options)
    .errors.map((item) => item.rule)
    .sort();
const TICK = '`';

const TABLE = [
  ['export default { async activate() {} };', []],
  [`import { assertPlain } from '${SDK_PACKAGE}';`, []],
  ["import { inspect } from 'node:util';", []],
  ["import type { A } from 'node:fs';", []],
  ["import fs from 'node:fs';", ['forbidden-import']],
  ["import fs from 'fs';", ['forbidden-import']],
  ["import 'node:child_process';", ['forbidden-import']],
  ["export * from 'node:net';", ['forbidden-import']],
  ["export { a } from 'lodash';", ['bare-specifier']],
  ["import x from 'node:sqlite';", ['bare-specifier']],
  [`import x from '${SDK_PACKAGE}/testkit';`, ['bare-specifier']],
  ["import x from './local.mjs';", ['relative-import']],
  ["import x from 'https://example.test/x.js';", ['relative-import']],
  ["import x from '#internal';", ['runtime-internal']],
  ["const m = await import('node:fs');", ['forbidden-import']],
  ["const n = 'x'; await import(n);", ['dynamic-import']],
  ["require('node:fs');", ['forbidden-import']],
  ['require(name);', ['require-call']],
  ["eval('1');", ['eval']],
  ["new Function('return 1');", ['new-function']],
  ['const a = process.env.KEY;', ['process-env']],
  ["const a = process['env'];", ['process-env']],
  ["process.binding('fs');", ['process-binding']],
  ["fetch('https://x.test');", ['direct-fetch']],
  ["globalThis.fetch('https://x.test');", ['direct-fetch']],
  ["await ctx.sdk.network.fetch('https://x.test');", []],
  ['const o = { async fetch(url) { return url; } };', []],
  ['// import fs from \'node:fs\'\n/* process.env */ const s = "process.env eval(1)";', []],
  ["const re = /import 'node:fs'/g; const half = 4 / 2 / 1;", []],
  [`const t = ${TICK}a \${1 + 1} b${TICK};`, []],
  [`const t = ${TICK}x \${process.env.KEY} y${TICK};`, ['process-env']],
  ["const unclosed = 'abc", ['syntax']],
  ['/* never closed', ['syntax']],
];

test('the scan table: every rule fires on its pattern and stays quiet on text that only looks like code', () => {
  for (const [source, expected] of TABLE) assert.deepEqual(rules(source), expected, source);
  const seen = new Set(TABLE.flatMap(([source]) => rules(source)));
  for (const rule of SCAN_RULES)
    if (rule !== 'undeclared-capability' && rule !== 'unused-capability')
      assert.ok(seen.has(rule), `no table row for ${rule}`);
});

test('findings carry a line and a column and format as file:line:column rule: message', () => {
  const found = scan("const a = 1;\nimport fs from 'node:fs';\n").errors[0];
  assert.equal(found.line, 2);
  assert.equal(found.column, 16); // the column of the quoted module name
  assert.match(formatFinding(found, 'index.mjs'), /^index\.mjs:2:16 forbidden-import: /);
});

test('capability mapping: used but undeclared is an error, declared but unused a warning, brackets are not seen', () => {
  const source =
    "export const handlers = { async a(i, ctx) { await ctx.sdk.data.insert({}); await ctx.sdk.events.emit('x', null); } };";
  const partial = scan(source, { capabilities: ['data:own'] });
  assert.deepEqual(
    partial.errors.map((item) => item.rule),
    ['undeclared-capability'],
  );
  assert.match(partial.errors[0].message, /sdk\.events\.emit needs the capability "events:emit"/);
  assert.deepEqual(partial.used_capabilities, ['data:own', 'events:emit']);
  const full = scan(source, { capabilities: ['data:own', 'events:emit', 'crypto:use'] });
  assert.equal(full.ok, true);
  assert.deepEqual(
    full.warnings.map((item) => item.rule),
    ['unused-capability'],
  );
  assert.equal(scan(source).ok, true);
  const hidden = scan("const area = 'events'; await ctx.sdk[area].emit('x', null);", { capabilities: [] });
  assert.deepEqual(hidden.used_capabilities, []);
  assert.equal(hidden.ok, true);
});

test('a large bundle scans in reasonable time', () => {
  const line = "const value = compute(1, 2) / 3; // note\nconst text = 'a string with a / slash';\n";
  const started = Date.now();
  const result = scan(line.repeat(20000));
  assert.equal(result.ok, true);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test('the fixture plugins in this repository pass their own scan with their declared capabilities', () => {
  for (const [dir, entry] of [
    ['hello', 'index.ts'],
    ['fake-payment', 'index.mjs'],
  ]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'fixtures', dir, 'plugin.json'), 'utf8'));
    const result = scan(fs.readFileSync(path.join(root, 'fixtures', dir, entry), 'utf8'), {
      capabilities: manifest.capabilities,
    });
    assert.deepEqual(result.errors, [], dir);
    assert.deepEqual(result.warnings, [], dir);
  }
});
