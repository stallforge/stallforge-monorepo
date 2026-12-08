import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkModuleEntry,
  checkModuleExport,
  checkMounted,
  ERROR_CODES,
  HOST_KEYS,
} from '../src/admin/module-contract.mjs';

const entry = (extra = {}) => ({
  id: 'hello',
  module: 'admin/modules/hello.mjs',
  attach_to: 'plugin.pages',
  permission: 'orders:read',
  title_key: 'hello.title',
  ...extra,
});

test('a complete entry has no problems', () => assert.deepEqual(checkModuleEntry(entry()), []));
test('each refusal names one stable code', () => {
  assert.deepEqual(
    checkModuleEntry(entry({ module: undefined })).map((p) => p.code),
    ['module_missing'],
  );
  assert.deepEqual(
    checkModuleEntry(entry({ module: '/abs.mjs' })).map((p) => p.code),
    ['module_outside_bundle'],
  );
  assert.deepEqual(
    checkModuleEntry(entry({ module: 'a/../b.mjs' })).map((p) => p.code),
    ['module_outside_bundle'],
  );
  assert.deepEqual(
    checkModuleEntry(entry({ module: 'a/b.css' })).map((p) => p.code),
    ['module_outside_bundle'],
  );
  assert.deepEqual(
    checkModuleEntry(entry({ permission: 'nope' })).map((p) => p.code),
    ['module_permission_missing'],
  );
  assert.deepEqual(
    checkModuleEntry(entry({ sha256: 'ABC' })).map((p) => p.code),
    ['module_hash_mismatch'],
  );
  for (const p of checkModuleEntry(entry({ module: 1, permission: 1 }))) {
    assert.ok(ERROR_CODES.includes(p.code));
  }
});
test('the export check wants a default object with mount', () => {
  assert.equal(checkModuleExport({ default: { mount() {} } }).ok, true);
  for (const bad of [null, {}, { default: () => 1 }, { default: { mount: 'x' } }]) {
    assert.equal(checkModuleExport(bad).ok, false);
  }
});
test('what mount returns is nothing or an object with unmount', () => {
  assert.deepEqual(checkMounted(undefined), { ok: true, unmount: null });
  assert.equal(checkMounted({ unmount() {} }).ok, true);
  for (const bad of [1, 'x', {}, { unmount: 1 }]) assert.equal(checkMounted(bad).ok, false);
});
test('the host key list is the whole surface and holds no token name', () => {
  assert.equal(HOST_KEYS.includes('token'), false);
  assert.equal(new Set(HOST_KEYS).size, HOST_KEYS.length);
});
