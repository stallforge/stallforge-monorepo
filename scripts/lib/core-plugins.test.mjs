import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verifyBundle } from '@stallforge/cli/bundle';
import { buildCorePlugin, installCorePlugins, listCorePlugins } from './core-plugins.mjs';
import { createRun } from './test-resources.mjs';

const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'core-plugin-sample');

test('listCorePlugins returns required plugins and skips the database driver', () => {
  const run = createRun({ name: 'list-core' });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), run.namePrefix));
  run.register({
    kind: 'tempdir',
    id: 'root',
    name: root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  });
  test.after(async () => {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
  });

  const write = (name, body) => {
    const dir = path.join(root, 'plugins', name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(body));
  };
  write('zeta', { name: 'zeta', required: true });
  write('alpha', { name: 'alpha', required: true });
  write('optional', { name: 'optional', required: false });
  write('plain', { name: 'plain' });
  write('database-postgres', { name: 'database-postgres', required: true });

  assert.deepEqual(listCorePlugins(root), ['alpha', 'zeta']);
});

test('buildCorePlugin writes a verified reproducible bundle', async () => {
  const run = createRun({ name: 'build-core' });
  test.after(async () => {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
  });

  const first = await buildCorePlugin(fixtureDir, { run });
  const second = await buildCorePlugin(fixtureDir, { run });
  assert.equal(verifyBundle(first).ok, true);
  assert.equal(verifyBundle(second).ok, true);
  const a = fs.readFileSync(path.join(first, 'index.mjs'));
  const b = fs.readFileSync(path.join(second, 'index.mjs'));
  assert.equal(Buffer.compare(a, b), 0);
});

test('installCorePlugins copies bundles into the image layout', async () => {
  const run = createRun({ name: 'install-core' });
  const imageDir = fs.mkdtempSync(path.join(os.tmpdir(), run.namePrefix));
  run.register({
    kind: 'tempdir',
    id: 'image',
    name: imageDir,
    cleanup: () => fs.rmSync(imageDir, { recursive: true, force: true }),
  });
  test.after(async () => {
    await run.cleanupAll();
    run.summary();
    run.leakCheck();
  });

  const bundleDir = await buildCorePlugin(fixtureDir, { run });
  installCorePlugins(imageDir, [{ name: 'core-sample', bundleDir }]);
  const installed = path.join(imageDir, 'core-sample');
  assert.equal(verifyBundle(installed).ok, true);
  assert.ok(fs.existsSync(path.join(installed, 'index.mjs')));
  assert.ok(fs.existsSync(path.join(installed, 'plugin.json')));
  assert.ok(fs.existsSync(path.join(installed, 'registry-entry.json')));
});
