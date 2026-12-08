import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { sha256Hex } from '../../src/admin/module-index.mjs';
import { describeProblems, looksLikeEsm, validateAdminModules } from '../../src/loader/admin-modules.mjs';

const GOOD = 'export default { mount() { return { unmount() {} }; } };\n';
const entry = (extra = {}) => ({
  id: 'hello',
  module: 'admin/modules/hello.mjs',
  attach_to: 'plugin.pages',
  permission: 'orders:read',
  title_key: 'hello.title',
  ...extra,
});

function plugin(t, { files = { 'admin/modules/hello.mjs': GOOD }, admin = [entry()] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return { manifest: { name: 'hello-plugin', admin }, dir };
}
const codes = (p, options) => validateAdminModules({ ...p, ...options }).map((x) => x.code);

test('a valid module passes', (t) => assert.deepEqual(codes(plugin(t)), []));
test('module_missing: the declared file is absent', (t) =>
  assert.deepEqual(codes(plugin(t, { files: {} })), ['module_missing']));
test('module_outside_bundle: the path climbs out of the folder', (t) =>
  assert.deepEqual(codes(plugin(t, { admin: [entry({ module: '../x.mjs' })] })), ['module_outside_bundle']));
test('module_too_large: the file is over the cap', (t) => {
  const p = plugin(t);
  const problems = validateAdminModules({ ...p, maxBytes: 20 });
  assert.deepEqual(
    problems.map((x) => x.code),
    ['module_too_large'],
  );
  assert.match(describeProblems(problems, 20)[0], /limit 20 bytes/);
});
test('module_hash_mismatch: the declared hash differs', (t) =>
  assert.deepEqual(codes(plugin(t, { admin: [entry({ sha256: 'c'.repeat(64) })] })), ['module_hash_mismatch']));
test('a declared hash that matches passes', (t) =>
  assert.deepEqual(codes(plugin(t, { admin: [entry({ sha256: sha256Hex(Buffer.from(GOOD)) })] })), []));
test('module_not_esm: CommonJS markers and a file with no export', (t) => {
  assert.deepEqual(codes(plugin(t, { files: { 'admin/modules/hello.mjs': 'module.exports = { mount() {} };\n' } })), [
    'module_not_esm',
  ]);
  assert.deepEqual(codes(plugin(t, { files: { 'admin/modules/hello.mjs': 'console.log(1);\n' } })), ['module_not_esm']);
});
test('module_permission_missing: the entry has no permission', (t) =>
  assert.deepEqual(codes(plugin(t, { admin: [entry({ permission: undefined })] })), ['module_permission_missing']));
test('module_duplicate_id: two entries share an id', (t) =>
  assert.ok(codes(plugin(t, { admin: [entry(), entry()] })).includes('module_duplicate_id')));
test('the ESM hint accepts import and export forms', () => {
  assert.equal(looksLikeEsm('import x from "y";\nexport default {};'), true);
  assert.equal(looksLikeEsm('const x = require("y");\nexport default {};'), false);
});
test('an entry without a module field is a screen or another kind and is ignored', (t) =>
  assert.deepEqual(codes(plugin(t, { admin: [{ id: 'x', attach_to: 'nav.sell' }], files: {} })), []));
