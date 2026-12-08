import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { unpackBundle } from '#contracts/src/registry/bundle-file.mjs';
import { sha256 } from '../src/lib/bundle.mjs';
import { sandbox, scaffold } from './helpers.mjs';

test('pack writes one file that unpacks to the folder bytes and refuses to overwrite', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pack-demo');
    assert.equal(await box.cli(['publish', project, '--source-tag', 'v0.1.0']), 0, box.text());
    const dist = path.join(project, 'dist', 'pack-demo-0.1.0');
    box.clear();
    assert.equal(await box.cli(['pack', dist, '--out', path.join(box.root, 'out.plugin-bundle')]), 0, box.text());
    const file = fs.readFileSync(path.join(box.root, 'out.plugin-bundle'));
    assert.match(box.text(), new RegExp(sha256(file)));
    assert.match(box.text(), /wrote/);
    const unpacked = unpackBundle(file);
    assert.equal(unpacked.ok, true);
    for (const item of unpacked.files) {
      assert.deepEqual(item.bytes, fs.readFileSync(path.join(dist, item.path)));
    }
    box.clear();
    assert.equal(await box.cli(['pack', dist, '--out', path.join(box.root, 'out.plugin-bundle')]), 1);
    assert.match(box.text(), /--force/);
    assert.equal(
      await box.cli(['pack', dist, '--out', path.join(box.root, 'out.plugin-bundle'), '--force']),
      0,
      box.text(),
    );
  } finally {
    box.dispose();
  }
});

test('pack refuses a folder with an extra package file and a missing folder is a usage error', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pack-bad');
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const dist = path.join(project, 'dist', 'pack-bad-0.1.0');
    fs.writeFileSync(path.join(dist, 'package.json'), '{}\n');
    box.clear();
    assert.equal(await box.cli(['pack', dist, '--out', path.join(box.root, 'bad.plugin-bundle')]), 1);
    assert.match(box.text(), /package\.json/);
    assert.equal(fs.existsSync(path.join(box.root, 'bad.plugin-bundle')), false);
    assert.equal(await box.cli(['pack']), 2);
    assert.equal(await box.cli(['pack', path.join(box.root, 'nope')]), 2);
  } finally {
    box.dispose();
  }
});

test('pack prints the default file name when --out is omitted', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pack-default');
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const dist = path.join(project, 'dist', 'pack-default-0.1.0');
    box.clear();
    assert.equal(await box.cli(['pack', dist], box.root), 0, box.text());
    assert.ok(fs.existsSync(path.join(box.root, 'pack-default-0.1.0.plugin-bundle')));
  } finally {
    box.dispose();
  }
});

test('pack is listed in CLI usage help', async () => {
  const box = sandbox();
  try {
    assert.equal(await box.cli(['help']), 0, box.text());
    assert.match(box.text(), /\bpack\b/);
    assert.match(box.text(), /offline installs/);
  } finally {
    box.dispose();
  }
});

test('two packs of the same folder are byte-identical', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pack-twin');
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const dist = path.join(project, 'dist', 'pack-twin-0.1.0');
    const a = path.join(box.root, 'a.plugin-bundle');
    const b = path.join(box.root, 'b.plugin-bundle');
    assert.equal(await box.cli(['pack', dist, '--out', a]), 0, box.text());
    assert.equal(await box.cli(['pack', dist, '--out', b]), 0, box.text());
    assert.deepEqual(fs.readFileSync(a), fs.readFileSync(b));
  } finally {
    box.dispose();
  }
});
