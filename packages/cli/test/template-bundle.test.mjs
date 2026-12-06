import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brand } from '#contracts/brand';
import { differences } from '../tools/sync-template.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const own = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

test('the bundled template folder equals the template source', () => {
  assert.deepEqual(differences(), []);
});

test('the package does not depend on the separate template package', () => {
  assert.equal(own.dependencies[`${brand.packageScope}/plugin-template`], undefined);
  assert.ok(own.files.includes('template'));
});

test('templates are read from the folder inside this package', async () => {
  const { loadTemplates } = await import('../src/lib/templates.mjs');
  const templates = await loadTemplates();
  assert.equal(templates.templatesRoot(), path.join(root, 'template', 'templates'));
  assert.deepEqual(templates.listTemplates(), ['example', 'payment']);
});

test('a packed tarball unpacked on its own can list and render every template', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-pack-'));
  try {
    const out = execFileSync(npm, ['pack', '--json', '--ignore-scripts', '--pack-destination', work], {
      cwd: root,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    const parsed = JSON.parse(out);
    const entry = Array.isArray(parsed) ? parsed[0] : parsed[Object.keys(parsed)[0]];
    execFileSync('tar', ['-xzf', path.join(work, entry.filename), '-C', work]);
    const loader = await import(pathToFileURL(path.join(work, 'package', 'src', 'lib', 'templates.mjs')).href);
    const templates = await loader.loadTemplates();
    assert.deepEqual(templates.listTemplates(), ['example', 'payment']);
    for (const name of templates.listTemplates()) {
      const files = templates.templateFiles(name).map((file) => file.path);
      assert.ok(files.includes('package.json'), name);
      assert.ok(files.includes('plugin.json'), name);
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});
