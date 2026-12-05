// Boundary rules for the core and for core plugins: the real tree must pass, and planted violations are reported by file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBoundaries, checkCorePlugins, checkNoPluginNames } from '../../tools/check-boundaries.mjs';

const REAL = fileURLToPath(new URL('../../', import.meta.url));
function tree(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'boundaries-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ imports: { '#sdk': 'sdk-package' } }));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

test('the real runtime tree passes every boundary rule', () => {
  assert.deepEqual(checkBoundaries(REAL).violations, []);
});

test('createRouteLayer and startServer stay inside the assembly (and commands for startServer)', (t) => {
  const root = tree(t, {
    'src/http/layer.mjs': 'export function createRouteLayer() {}\ncreateRouteLayer();\n',
    'src/kernel/assemble.mjs':
      "import { createRouteLayer } from '../http/layer.mjs';\nimport { startServer } from '../http/server.mjs';\ncreateRouteLayer();\nstartServer();\n",
    'src/commands/serve.mjs': "import { startServer } from '../http/server.mjs';\nstartServer();\n",
    'src/rogue.mjs':
      "import { createRouteLayer } from './http/layer.mjs';\nimport { startServer } from './http/server.mjs';\ncreateRouteLayer();\nstartServer();\n",
  });
  const found = checkBoundaries(root).violations.join('\n');
  assert.match(found, /src\/rogue\.mjs.*createRouteLayer/);
  assert.match(found, /src\/rogue\.mjs.*startServer/);
  assert.doesNotMatch(found, /src\/kernel\/assemble\.mjs.*createRouteLayer/);
  assert.doesNotMatch(found, /src\/commands\/serve\.mjs.*startServer/);
});

test('core code that imports the test host, a plugin package, fixtures or a plugins folder, or names a plugin, is reported', (t) => {
  const root = tree(t, {
    'plugins/shop-pay/index.mjs': 'export default {};\n',
    'src/a.mjs': "import x from '#sdk/testkit';\nexport default x;\n",
    'src/b.mjs': "import y from '@acme/plugin-stripe';\nexport default y;\n",
    'src/c.mjs': "import z from '../../plugins/shop-pay/index.mjs';\nexport default z;\n",
    'src/d.mjs': "export const wanted = 'shop-pay';\n",
    'src/e.mjs': "export const ref = 'ref-cache';\n",
    'src/f.mjs': "import ok from '#sdk';\nexport default ok;\n",
  });
  const found = checkBoundaries(root).violations.join('\n');
  for (const file of ['a', 'b', 'c', 'd', 'e']) assert.match(found, new RegExp(`src/${file}.mjs`));
  assert.doesNotMatch(found, /src\/f.mjs/);
  assert.deepEqual(checkNoPluginNames(tree(t, { 'src/ok.mjs': "export const x = 'plain';\n" })).violations, []);
});

test('session locks, named statements, listen/notify and a pg import are refused', (t) => {
  const root = tree(t, {
    'src/a.mjs': 'export const x = pg_advisory_lock;\n',
    'src/b.mjs': 'await client.query("PREPARE name AS SELECT 1");\n',
    'src/c.mjs': 'await client.query("LISTEN name");\n',
    'src/d.mjs': "import pg from 'pg';\nexport default pg;\n",
    'src/ok.mjs': 'export const locked = pg_advisory_xact_lock;\n',
  });
  const found = checkBoundaries(root).violations.join('\n');
  for (const file of ['a', 'b', 'c', 'd']) assert.match(found, new RegExp(`src/${file}.mjs`));
  assert.doesNotMatch(found, /src\/ok.mjs/);
});

test('a core plugin may import the SDK, small node modules and its own files and nothing else', (t) => {
  const root = tree(t, {
    'plugins/good/index.mjs':
      "import { x } from 'sdk-package';\nimport path from 'node:path';\nimport own from './lib/own.mjs';\nimport type { T } from 'whatever';\nexport default [x, path, own];\n",
    'plugins/good/lib/own.mjs': 'export default 1;\n',
    'plugins/bad/index.mjs':
      "import fs from 'node:fs';\nimport lodash from 'lodash';\nimport core from '../../src/kernel/assemble.mjs';\nimport other from '../good/index.mjs';\nexport default [fs, lodash, core, other];\n",
    'src/a.mjs': 'export default 1;\n',
  });
  const { violations, files } = checkCorePlugins(root);
  assert.equal(files, 3);
  assert.equal(violations.filter((v) => v.startsWith('plugins/good')).length, 0);
  assert.equal(violations.filter((v) => v.startsWith('plugins/bad')).length, 4);
  assert.deepEqual(checkCorePlugins(tree(t, { 'src/a.mjs': 'export default 1;\n' })), {
    violations: [],
    files: 0,
  });
});
