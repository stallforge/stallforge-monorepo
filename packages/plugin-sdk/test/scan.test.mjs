import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DRIVER_NODE_BUILTINS,
  formatFinding,
  SCAN_PROFILES,
  SCAN_RULES,
  SDK_PACKAGE,
  STORAGE_NODE_BUILTINS,
  scan,
} from '../src/scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rules = (source, options) =>
  scan(source, options)
    .errors.map((item) => item.rule)
    .sort();
const TICK = '`';

const TABLE = [
  ['export default { async activate() {} };', []],
  [`import { assertPlain } from '${SDK_PACKAGE}';`, []],
  [`import { parseMinor } from '${SDK_PACKAGE}/money';`, []],
  ["import { parseMinor } from '#sdk/money';", []],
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

const DRIVER = { profile: 'database-driver' };
const DRIVER_SOURCES = [
  ["import net from 'node:net';", 'forbidden-import'],
  ["import tls from 'node:tls';", 'forbidden-import'],
  ["import { lookup } from 'node:dns/promises';", 'forbidden-import'],
  ["import dns from 'node:dns';", 'forbidden-import'],
  ["import crypto from 'node:crypto';", 'bare-specifier'],
  ["import { Readable } from 'node:stream';", 'bare-specifier'],
  ["import os from 'node:os';", 'bare-specifier'],
  ["import zlib from 'node:zlib';", 'bare-specifier'],
  ["import { createRequire } from 'node:module';", 'forbidden-import'],
  ['const url = process.env.DATABASE_URL;', 'process-env'],
];

test('without a profile the driver imports and process.env are refused, as before', () => {
  for (const [source, rule] of DRIVER_SOURCES) assert.deepEqual(rules(source), [rule], source);
});

test('the database-driver profile accepts the driver built-ins and process.env', () => {
  for (const [source] of DRIVER_SOURCES) assert.deepEqual(rules(source, DRIVER), [], source);
  assert.equal(scan("import net from 'node:net';\nconst a = process.env.X;", DRIVER).ok, true);
});

test('the database-driver profile still refuses everything else that is dangerous', () => {
  const still = [
    ["import cp from 'node:child_process';", ['forbidden-import']],
    ["import { Worker } from 'node:worker_threads';", ['forbidden-import']],
    ["import vm from 'node:vm';", ['forbidden-import']],
    ["import http from 'node:http';", ['forbidden-import']],
    ["import https from 'node:https';", ['forbidden-import']],
    ["import http2 from 'node:http2';", ['forbidden-import']],
    ["import dgram from 'node:dgram';", ['forbidden-import']],
    ["import cluster from 'node:cluster';", ['forbidden-import']],
    ["import fs from 'node:fs';", ['forbidden-import']],
    ["new Function('return 1');", ['new-function']],
    ["eval('1');", ['eval']],
    ["fetch('https://x.test');", ['direct-fetch']],
    ["import x from './local.mjs';", ['relative-import']],
    ["import x from 'lodash';", ['bare-specifier']],
    ["process.binding('fs');", ['process-binding']],
    ["require('node:vm');", ['forbidden-import']],
  ];
  for (const [source, expected] of still) assert.deepEqual(rules(source, DRIVER), expected, source);
});

test('an unknown profile name is a TypeError and the exports name the profile and its built-ins', () => {
  assert.throws(() => scan('export default {};', { profile: 'wide-open' }), TypeError);
  assert.throws(() => scan('export default {};', { profile: '' }), TypeError);
  assert.deepEqual(Object.keys(SCAN_PROFILES), ['database-driver', 'storage']);
  assert.deepEqual(
    [...DRIVER_NODE_BUILTINS],
    ['net', 'tls', 'dns', 'dns/promises', 'crypto', 'stream', 'os', 'zlib', 'module'],
  );
  assert.deepEqual([...STORAGE_NODE_BUILTINS], ['fs', 'fs/promises', 'crypto']);
  assert.equal(Object.isFrozen(SCAN_PROFILES), true);
  assert.equal(Object.isFrozen(DRIVER_NODE_BUILTINS), true);
  assert.equal(Object.isFrozen(STORAGE_NODE_BUILTINS), true);
  assert.equal(scan('export default {};', { profile: undefined }).ok, true);
});

const STORAGE = { profile: 'storage' };
const STORAGE_SOURCES = [
  ["import fs from 'node:fs';", 'forbidden-import'],
  ["import { open } from 'node:fs/promises';", 'forbidden-import'],
  ["import crypto from 'node:crypto';", 'bare-specifier'],
];

test('without a profile the storage imports are refused, as before', () => {
  for (const [source, rule] of STORAGE_SOURCES) assert.deepEqual(rules(source), [rule], source);
});

test('the storage profile accepts fs, fs/promises and crypto', () => {
  for (const [source] of STORAGE_SOURCES) assert.deepEqual(rules(source, STORAGE), [], source);
  assert.equal(
    scan(
      "import fs from 'node:fs';\nimport crypto from 'node:crypto';\nimport { open } from 'node:fs/promises';",
      STORAGE,
    ).ok,
    true,
  );
});

test('the storage profile still refuses other dangerous imports and a non-storage plugin importing fs is refused', () => {
  const still = [
    ["import cp from 'node:child_process';", ['forbidden-import']],
    ["import net from 'node:net';", ['forbidden-import']],
    ["import http from 'node:http';", ['forbidden-import']],
    ["import { Worker } from 'node:worker_threads';", ['forbidden-import']],
    ["import vm from 'node:vm';", ['forbidden-import']],
    ['const x = process.env.X;', ['process-env']],
    ["eval('1');", ['eval']],
    ["fetch('https://x.test');", ['direct-fetch']],
  ];
  for (const [source, expected] of still) assert.deepEqual(rules(source, STORAGE), expected, source);
  assert.deepEqual(rules("import fs from 'node:fs';"), ['forbidden-import']);
  assert.deepEqual(rules("import fs from 'node:fs';", DRIVER), ['forbidden-import']);
});
