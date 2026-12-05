import assert from 'node:assert/strict';
import test from 'node:test';
import { makeParts } from './helpers.mjs';

test('the loader names a plugin manifest and bundle location, and nothing for an unknown plugin', async (t) => {
  const parts = await makeParts();
  t.after(() => parts.close());
  const written = await parts.install('alpha', { manifest: { features: ['alpha.demo'] } });
  const loader = await parts.makeLoader();
  await loader.loadAll();
  assert.equal(loader.manifestOf('alpha').name, 'alpha');
  assert.deepEqual(loader.manifestOf('alpha').features, ['alpha.demo']);
  const bundle = loader.bundleOf('alpha');
  assert.equal(bundle.sha256, written.sha);
  assert.equal(bundle.dir, written.dir);
  assert.ok(bundle.file.endsWith(`${written.sha}.mjs`));
  assert.equal(loader.manifestOf('nobody'), null);
  assert.equal(loader.bundleOf('nobody'), null);
});
