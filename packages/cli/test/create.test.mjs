import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { SLOTS, validateManifestText } from '#contracts/src/manifest/validate.mjs';
import { listFiles, sandbox, scaffold } from './helpers.mjs';

const read = (project, file) => fs.readFileSync(path.join(project, file), 'utf8');

test('create writes the example plugin with a valid manifest and no placeholder left', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'hello-demo');
    for (const file of [
      '.gitignore',
      'README.md',
      'package.json',
      'plugin.json',
      'src/index.ts',
      'test/manifest.test.ts',
      'test/plugin.test.ts',
      'tsconfig.json',
    ]) {
      assert.ok(fs.existsSync(path.join(project, file)), file);
    }
    const check = validateManifestText(read(project, 'plugin.json'));
    assert.deepEqual(check.errors, []);
    assert.equal(check.manifest.name, 'hello-demo');
    assert.equal(check.manifest.license, 'MIT-0');
    for (const file of listFiles(project)) assert.doesNotMatch(read(project, file), /__[A-Z][A-Z_]*[A-Z]__/, file);
    assert.equal(JSON.parse(read(project, 'package.json')).name, 'hello-demo');
  } finally {
    box.dispose();
  }
});

test('create refuses a bad name, an unknown template and a folder that is not empty', async () => {
  const box = sandbox();
  try {
    assert.equal(await box.cli(['create', 'Bad Name']), 2);
    assert.match(box.text(), /not a valid plugin name/);
    box.clear();
    assert.equal(await box.cli(['create', 'ok-name', '--type', 'nothing']), 2);
    assert.match(box.text(), /unknown template "nothing"; available: example/);
    box.clear();
    fs.mkdirSync(path.join(box.root, 'taken'));
    fs.writeFileSync(path.join(box.root, 'taken', 'file.txt'), 'x');
    assert.equal(await box.cli(['create', 'taken']), 1);
    assert.match(box.text(), /already exists and is not empty/);
  } finally {
    box.dispose();
  }
});

test('create takes slot names from the registry and refuses others with the list', async () => {
  const box = sandbox();
  try {
    assert.equal(await box.cli(['create', 'x-demo', '--slot', 'not-a-slot']), 2);
    for (const slot of SLOTS.slots) assert.match(box.text(), new RegExp(slot.name));
    box.clear();
    assert.equal(await box.cli(['create', 'x-demo', '--slot', 'tax']), 2);
    assert.match(box.text(), /scoped to store/);
    box.clear();
    assert.equal(await box.cli(['create', 'x-demo', '--type', 'payment', '--slot', 'cache']), 2);
  } finally {
    box.dispose();
  }
});

test('create --slot works for every registry slot: valid manifest, registry mode, one stub per handler', async () => {
  const box = sandbox();
  try {
    for (const slot of SLOTS.slots) {
      const extra = slot.scope === null ? [] : ['--scope-value', 'main'];
      const project = await scaffold(box, `s-${slot.name}`, ['--slot', slot.name, ...extra]);
      const check = validateManifestText(read(project, 'plugin.json'));
      assert.deepEqual(check.errors, [], slot.name);
      assert.equal(check.manifest.type, slot.name);
      assert.equal(check.manifest.slots[0].mode, slot.mode);
      for (const handler of slot.handlers)
        assert.match(read(project, 'src/index.ts'), new RegExp(`async ${handler}\\(`), `${slot.name} ${handler}`);
      assert.ok(!fs.existsSync(path.join(project, 'test', 'plugin.test.ts')));
      assert.ok(fs.existsSync(path.join(project, 'test', 'manifest.test.ts')));
    }
  } finally {
    box.dispose();
  }
});
