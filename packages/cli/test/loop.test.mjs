import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { BUNDLE_FILES, verifyBundle } from '../src/lib/bundle.mjs';
import { applyBad, BAD_PLUGINS, sandbox, scaffold } from './helpers.mjs';

test('the contributor loop from an empty folder: create, test, validate, publish, verify, dev', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'loop-demo');
    assert.equal(await box.cli(['test', project]), 0, box.text());
    assert.equal(await box.cli(['validate', project]), 0, box.text());
    assert.equal(await box.cli(['publish', project, '--source-tag', 'v0.1.0']), 0, box.text());
    const dist = path.join(project, 'dist', 'loop-demo-0.1.0');
    assert.deepEqual(fs.readdirSync(dist).sort(), Object.values(BUNDLE_FILES).sort());
    assert.equal(verifyBundle(dist).ok, true);
    assert.equal(await box.cli(['validate', dist]), 0, box.text());
    assert.equal(await box.cli(['dev', project, '--once']), 0, box.text());
    assert.equal(await box.cli(['doctor', project]), 0, box.text());
  } finally {
    box.dispose();
  }
});

test('the payment template passes its slot suite as shipped, publishes, and the published bundle validates', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pay-loop', ['--type', 'payment']);
    assert.equal(await box.cli(['test', project]), 0, box.text());
    assert.equal(await box.cli(['validate', project]), 0, box.text());
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const dist = path.join(project, 'dist', 'pay-loop-0.1.0');
    const entry = JSON.parse(fs.readFileSync(path.join(dist, 'registry-entry.json'), 'utf8'));
    assert.deepEqual(entry.slots, [{ slot: 'payment', mode: 'multi' }]);
    assert.equal(await box.cli(['validate', dist]), 0, box.text());
  } finally {
    box.dispose();
  }
});

test('a slot plugin made by create --slot validates and publishes', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'lock-loop', ['--slot', 'lock']);
    assert.equal(await box.cli(['validate', project]), 0, box.text());
    assert.equal(await box.cli(['publish', project]), 0, box.text());
    const entry = JSON.parse(
      fs.readFileSync(path.join(project, 'dist', 'lock-loop-0.1.0', 'registry-entry.json'), 'utf8'),
    );
    assert.equal(entry.slots[0].slot, 'lock');
  } finally {
    box.dispose();
  }
});

for (const row of BAD_PLUGINS) {
  test(`a bad plugin (${row.id}) is stopped at validate and at publish, and no bundle is written`, async () => {
    const box = sandbox();
    try {
      const project = await scaffold(box, 'bad-demo');
      applyBad(project, row);
      assert.equal(await box.cli(['validate', project]), 1, box.text());
      box.clear();
      assert.equal(await box.cli(['publish', project]), 1, box.text());
      for (const pattern of [/bad-demo/, /publish stopped, nothing was written/, ...row.expect])
        assert.match(box.text(), pattern);
      assert.ok(!fs.existsSync(path.join(project, 'dist')));
    } finally {
      box.dispose();
    }
  });
}
