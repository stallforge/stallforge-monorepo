import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPublicFieldFiles, validateManifest } from '../src/manifest/validate.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hello = () => JSON.parse(fs.readFileSync(path.join(root, 'fixtures/plugins/hello/plugin.json'), 'utf8'));
const route = (extra = {}) => ({
  method: 'GET',
  path: '/store/things',
  handler: 'listThings',
  policy: 'publishable',
  public_fields: 'public-fields.json',
  ...extra,
});
const manifestWith = (...routes) => ({ ...hello(), routes });
const refused = (manifest, fragment) => {
  const result = validateManifest(manifest);
  assert.equal(result.ok, false, 'should have been refused');
  assert.ok(
    result.errors.some((text) => text.includes(fragment)),
    `${fragment} not found in: ${result.errors.join('; ')}`,
  );
};

test('a publishable route with an allow-list path, embed and a rate limit is accepted', () => {
  const result = validateManifest(manifestWith(route({ embed: true, rate_limit: 120 })));
  assert.equal(result.ok, true, result.errors.join('; '));
  assert.equal(result.manifest.routes[0].policy, 'publishable');
  assert.equal(result.manifest.routes[0].public_fields, 'public-fields.json');
});

test('public and permission policies still validate and carry no publishable flags', () => {
  const plain = { method: 'GET', path: '/a', handler: 'a', policy: 'public' };
  const perm = { method: 'POST', path: '/b', handler: 'b', policy: 'orders:write' };
  assert.equal(validateManifest(manifestWith(plain, perm)).ok, true);
});

test('a publishable route without public_fields is refused', () => {
  const { public_fields: _gone, ...bare } = route();
  refused(manifestWith(bare), 'public_fields');
});

test('public_fields, embed and rate_limit are refused on a route that is not publishable', () => {
  for (const extra of [{ public_fields: 'public-fields.json' }, { embed: true }, { rate_limit: 10 }]) {
    refused(manifestWith({ method: 'GET', path: '/a', handler: 'a', policy: 'orders:read', ...extra }), 'publishable');
  }
});

test('embed is refused on a route that is not GET', () => {
  refused(manifestWith(route({ method: 'POST', embed: true })), 'embed');
});

test('rate_limit must be an integer from 1 to 10000', () => {
  for (const bad of [0, -1, 1.5, 10001, '10']) refused(manifestWith(route({ rate_limit: bad })), '/rate_limit');
});

test('public_fields must be a safe relative path', () => {
  for (const bad of ['../x.json', '/etc/passwd', 'a/../b.json', '']) {
    refused(manifestWith(route({ public_fields: bad })), '/public_fields');
  }
});

test('the screen permission field does not accept publishable', () => {
  const m = {
    ...hello(),
    screens: [{ id: 'one', attach_to: 'orders.list', file: 'one.js', permission: 'publishable' }],
  };
  assert.equal(validateManifest(m).ok, false);
});

test('two routes may share one allow-list file and each path is checked on its own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-pub-'));
  try {
    fs.writeFileSync(path.join(dir, 'public-fields.json'), '{"allow":["id"]}');
    const shared = validateManifest(manifestWith(route(), route({ path: '/store/other', handler: 'other' })));
    assert.equal(shared.ok, true);
    assert.deepEqual(checkPublicFieldFiles(shared.manifest, dir), []);
    const mixed = validateManifest(
      manifestWith(route(), route({ path: '/store/other', public_fields: 'missing.json' })),
    );
    const problems = checkPublicFieldFiles(mixed.manifest, dir);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /\/routes\/1\/public_fields/);
    assert.match(problems[0], /missing\.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a directory or a symlink out of the plugin folder does not count as an allow-list file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-pub-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-out-'));
  try {
    fs.mkdirSync(path.join(dir, 'public-fields.json'));
    fs.writeFileSync(path.join(outside, 'x.json'), '{"allow":["id"]}');
    fs.symlinkSync(path.join(outside, 'x.json'), path.join(dir, 'link.json'));
    const m = validateManifest(manifestWith(route(), route({ path: '/store/l', public_fields: 'link.json' })));
    assert.equal(checkPublicFieldFiles(m.manifest, dir).length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
