import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { applyBad, BAD_PLUGINS, edit, sandbox, scaffold } from './helpers.mjs';

test('a fresh example plugin validates', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'good-demo');
    assert.equal(await box.cli(['validate', project]), 0, box.text());
    assert.match(box.text(), /good-demo: valid \(0 warning\(s\)\)/);
  } finally {
    box.dispose();
  }
});

for (const row of BAD_PLUGINS) {
  test(`validate rejects: ${row.id}`, async () => {
    const box = sandbox();
    try {
      const project = await scaffold(box, 'bad-demo');
      applyBad(project, row);
      assert.equal(await box.cli(['validate', project]), 1, box.text());
      for (const pattern of [/bad-demo/, ...row.expect]) assert.match(box.text(), pattern);
    } finally {
      box.dispose();
    }
  });
}

test('a declared but unused capability is a warning, not an error', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'warn-demo');
    edit(project, 'plugin.json', (text) =>
      text.replace('"capabilities": ["events:emit"]', '"capabilities": ["events:emit", "settings:read"]'),
    );
    assert.equal(await box.cli(['validate', project]), 0, box.text());
    assert.match(box.text(), /warning: warn-demo: unused-capability: .*settings:read/);
  } finally {
    box.dispose();
  }
});

test('a folder without plugin.json is reported in plain words', async () => {
  const box = sandbox();
  try {
    fs.mkdirSync(path.join(box.root, 'empty-demo'));
    assert.equal(await box.cli(['validate', path.join(box.root, 'empty-demo')]), 1);
    assert.match(box.text(), /empty-demo: plugin\.json was not found/);
  } finally {
    box.dispose();
  }
});
