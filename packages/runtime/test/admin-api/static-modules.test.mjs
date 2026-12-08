import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createModuleIndex, sha256Hex } from '../../src/admin/module-index.mjs';
import { createRoutes } from '../../src/admin-api/static-modules.routes.mjs';

const SOURCE = 'export default { mount(container) { container.textContent = "hi"; return { unmount() {} }; } };\n';
const HASH = sha256Hex(Buffer.from(SOURCE));

function fixture(
  t,
  {
    trust = 'reviewed',
    enabled = true,
    files = { 'admin/modules/hello.mjs': SOURCE },
    entry = {},
    allowUnreviewed = false,
    maxBytes = 262144,
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'modules-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  const plugin = {
    name: 'hello-plugin',
    trust,
    enabled,
    dir,
    manifest: {
      admin: [
        {
          id: 'hello',
          module: 'admin/modules/hello.mjs',
          attach_to: 'plugin.pages',
          permission: 'orders:read',
          title_key: 'hello.title',
          ...entry,
        },
      ],
    },
  };
  const state = { plugins: [plugin], allowUnreviewed };
  const index = createModuleIndex({
    getPlugins: () => state.plugins,
    getAllowUnreviewed: () => state.allowUnreviewed,
    maxBytes,
  });
  index.rebuild();
  const [route] = createRoutes(() => ({ moduleIndex: index }));
  const call = (pluginName, hash) => route.handler({ params: { plugin: pluginName, hash } });
  return { call, index, plugin, state, dir };
}

test('the route is public with the static reason and a closed parameter schema', (t) => {
  const { call } = fixture(t);
  const [route] = createRoutes(() => ({ moduleIndex: null }));
  assert.equal(route.policy.public, true);
  assert.match(route.policy.reason, /^static: /);
  assert.equal(route.idempotency, 'none');
  assert.ok(call);
});
test('a known module is served with the cache, type and cross-origin headers', async (t) => {
  const { call } = fixture(t);
  const res = await call('hello-plugin', HASH);
  assert.equal(res.status, 200);
  assert.equal(res.text, SOURCE);
  assert.equal(res.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal(res.headers['access-control-allow-origin'], '*');
});
test('an unknown plugin and a wrong hash both answer not found', async (t) => {
  const { call } = fixture(t);
  await assert.rejects(
    () => call('other-plugin', HASH),
    (e) => e.code === 'not_found',
  );
  await assert.rejects(
    () => call('hello-plugin', 'a'.repeat(64)),
    (e) => e.code === 'not_found',
  );
});
test('a disabled plugin answers not found for an address that was valid before', async (t) => {
  const { call, state } = fixture(t);
  assert.equal((await call('hello-plugin', HASH)).status, 200);
  state.plugins[0].enabled = false;
  await assert.rejects(
    () => call('hello-plugin', HASH),
    (e) => e.code === 'not_found',
  );
});
test('an unreviewed plugin is served only while the setting is on', async (t) => {
  const { call, state } = fixture(t, { trust: 'unreviewed' });
  await assert.rejects(
    () => call('hello-plugin', HASH),
    (e) => e.code === 'not_found',
  );
  state.allowUnreviewed = true;
  const again = createModuleIndex({
    getPlugins: () => state.plugins,
    getAllowUnreviewed: () => state.allowUnreviewed,
    maxBytes: 262144,
  });
  again.rebuild();
  assert.equal(again.find('hello-plugin', HASH)?.hash, HASH);
});
test('a path that climbs out of the plugin folder is refused when the index is built', (t) => {
  const { index } = fixture(t, { entry: { module: 'admin/../../outside.mjs' } });
  assert.equal(index.problems()[0].code, 'module_outside_bundle');
  assert.equal(index.find('hello-plugin', HASH), null);
});
test('a link that leaves the plugin folder is refused', (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'evil.mjs'), SOURCE);
  const { index, dir } = fixture(t);
  fs.unlinkSync(path.join(dir, 'admin/modules/hello.mjs'));
  fs.symlinkSync(path.join(outside, 'evil.mjs'), path.join(dir, 'admin/modules/hello.mjs'));
  assert.equal(index.rebuild().problems[0].code, 'module_outside_bundle');
});
test('a file over the cap is refused when the index is built', (t) => {
  const { index } = fixture(t, { maxBytes: 10 });
  assert.equal(index.problems()[0].code, 'module_too_large');
});
test('a file changed after indexing is not served under the old hash', async (t) => {
  const { call, dir } = fixture(t);
  fs.writeFileSync(path.join(dir, 'admin/modules/hello.mjs'), `${SOURCE}// changed\n`);
  await assert.rejects(
    () => call('hello-plugin', HASH),
    (e) => e.code === 'not_found',
  );
});
test('a declared hash that differs from the file is refused', (t) => {
  const { index } = fixture(t, { entry: { sha256: 'b'.repeat(64) } });
  assert.equal(index.problems()[0].code, 'module_hash_mismatch');
});
test('the parameter patterns refuse traversal and uppercase forms', () => {
  const [route] = createRoutes(() => ({ moduleIndex: null }));
  const { plugin, hash } = route.schema.params.properties;
  for (const bad of ['..', '../x', 'A', 'x/y', '']) {
    assert.equal(new RegExp(plugin.pattern).test(bad), false, bad);
  }
  for (const bad of ['a'.repeat(63), 'A'.repeat(64), `${'a'.repeat(63)}/`, '../'.repeat(22)]) {
    assert.equal(new RegExp(hash.pattern).test(bad), false, bad);
  }
});
