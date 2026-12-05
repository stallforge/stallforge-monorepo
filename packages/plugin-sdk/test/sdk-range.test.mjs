import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPlugin, SDK_VERSION } from '../src/loader.mjs';
import { baseManifest, createFixture, makePluginDir } from '../src/testkit.mjs';

const [major, minor, patch] = SDK_VERSION.split('.').map(Number);
const accepted = [`^${major}.${minor}.0`, `~${major}.${minor}.0`, `>=${major}.${minor}.0`, SDK_VERSION];
const refusedRanges = [
  `^${major}.${minor + 1}.0`,
  `^${major + 1}.0.0`,
  `>=${major}.${minor + 1}.0`,
  `${major}.${minor}.${patch + 1}`,
  `~${major}.${minor}.${patch + 1}`,
];

const load = (range, files = {}, extra = {}) =>
  loadPlugin({ dir: makePluginDir({ manifest: baseManifest({ sdk: range, ...extra }), files }), ...createFixture() });

for (const range of accepted) {
  test(`range ${range} accepts the running sdk ${SDK_VERSION}`, async () => {
    const loaded = await load(range);
    assert.equal(loaded.state, 'active', loaded.errors.join('; '));
  });
}

for (const range of refusedRanges) {
  test(`range ${range} is refused with a message that names both sides`, async () => {
    const loaded = await load(range);
    assert.equal(loaded.state, 'refused');
    assert.equal(loaded.code, 'sdk_range_not_supported');
    assert.equal(loaded.errors[0], `plugin needs sdk ${range} but this host runs sdk ${SDK_VERSION}`);
  });
}

test('a refused plugin never has its code imported', async () => {
  globalThis.__rangeImported = false;
  const loaded = await load(
    `^${major + 1}.0.0`,
    { 'index.mjs': 'globalThis.__rangeImported = true; export default { async activate() {} };' },
    { entry: 'index.mjs' },
  );
  assert.equal(loaded.state, 'refused');
  assert.equal(globalThis.__rangeImported, false);
});

test('a malformed range is refused by the manifest check, not by the range check', async () => {
  for (const range of ['^1', 'latest', '>= 0.1.0']) {
    const loaded = await load(range);
    assert.equal(loaded.state, 'refused');
    assert.equal(loaded.code, 'manifest_invalid');
    assert.ok(loaded.errors.some((message) => message.startsWith('/sdk:')));
  }
});
