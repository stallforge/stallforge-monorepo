import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pinImagePlugins } from '../../tools/pin-image-plugins.mjs';
import { writePlugin } from '../loader/helpers.mjs';

test('pin-image-plugins writes a stable allow-list for verified bundles', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-tool-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const first = writePlugin(root, 'alpha', { source: 'export default { handlers: {} };\n' });
  const second = writePlugin(root, 'beta', { source: 'export default { handlers: {} };\n' });
  const out = path.join(root, 'image-plugins.json');
  const once = pinImagePlugins({ pluginsDir: root, outFile: out });
  assert.deepEqual(
    once.plugins.map((item) => item.name),
    ['alpha', 'beta'],
  );
  assert.equal(once.plugins[0].sha256, first.sha);
  assert.equal(once.plugins[1].sha256, second.sha);
  const bytes = fs.readFileSync(out);
  pinImagePlugins({ pluginsDir: root, outFile: out });
  assert.deepEqual(fs.readFileSync(out), bytes);

  fs.writeFileSync(path.join(root, 'alpha', `${first.sha}.mjs`), 'export default {};\n');
  assert.throws(() => pinImagePlugins({ pluginsDir: root, outFile: out }), /hash/);
});
