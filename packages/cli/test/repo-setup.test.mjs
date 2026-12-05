import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { brand } from '../../contracts/src/brand/index.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json'));

test('the package is a publishable ES module for Node 24.15 or later, with exact pins', () => {
  assert.notEqual(pkg.private, true);
  assert.equal(pkg.publishConfig?.access, 'public');
  assert.equal(pkg.repository?.url, `git+https://github.com/${brand.slug}/${brand.slug}-monorepo.git`);
  assert.deepEqual([pkg.type, pkg.version, pkg.engines.node], ['module', '0.2.0', '>=24.15.0']);
  for (const [name, spec] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    // Workspace and sibling file: links are allowed; every other pin must be exact.
    if (spec.startsWith('file:') || spec.startsWith('workspace:')) continue;
    assert.match(spec, /^\d+\.\d+\.\d+$/, name);
  }
});

test('scripts, bin, exports and readme are in place', () => {
  for (const name of ['test', 'lint', 'typecheck', 'brand:check', 'plan-ids:check']) {
    assert.equal(typeof pkg.scripts[name], 'string', name);
  }
  assert.equal(pkg.bin?.[brand.cliName], './bin/cli.mjs');
  assert.ok(pkg.exports?.['.']);
  assert.ok(pkg.exports?.['./bundle']);
  assert.ok(fs.existsSync(path.join(root, 'bin/cli.mjs')));
  assert.match(read('README.md'), /## Checks/);
  assert.match(read('README.md'), /About the name/);
});
