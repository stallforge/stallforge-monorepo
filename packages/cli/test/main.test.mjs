import assert from 'node:assert/strict';
import test from 'node:test';
import { BUNDLER_PIN, BUNDLER_VERSION } from '../src/lib/build.mjs';
import { CLI_NAME } from '../src/lib/names.mjs';
import { edit, sandbox, scaffold } from './helpers.mjs';

test('no arguments print the usage and exit 2; help exits 0; an unknown command exits 2', async () => {
  const box = sandbox();
  try {
    assert.equal(await box.cli([]), 2);
    assert.match(box.text(), new RegExp(`usage: ${CLI_NAME}`));
    assert.match(box.text(), /create[\s\S]*dev[\s\S]*test[\s\S]*validate[\s\S]*publish[\s\S]*doctor/);
    box.clear();
    assert.equal(await box.cli(['help']), 0);
    box.clear();
    assert.equal(await box.cli(['frobnicate']), 2);
    assert.match(box.text(), /unknown command "frobnicate"/);
    box.clear();
    assert.equal(await box.cli(['validate', '--nope']), 2);
  } finally {
    box.dispose();
  }
});

test('the bundler is pinned to one exact version and the installed one matches', () => {
  assert.match(BUNDLER_PIN, /^\d+\.\d+\.\d+$/);
  assert.equal(BUNDLER_VERSION, BUNDLER_PIN);
});

test('doctor passes in a healthy plugin folder and prints one line per check', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'doc-demo');
    box.clear();
    assert.equal(await box.cli(['doctor', project]), 0, box.text());
    assert.equal(box.lines.out.length, 7);
    assert.match(box.text(), /ok {3}plugin: doc-demo reads cleanly/);
    assert.match(box.text(), /ok {3}bundler: rolldown /);
  } finally {
    box.dispose();
  }
});

test('doctor fails and names the plugin when the manifest range is unsupported', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'doc-demo');
    edit(project, 'plugin.json', (text) => text.replace(/"sdk": "[^"]+"/, '"sdk": "^9.0.0"'));
    assert.equal(await box.cli(['doctor', project]), 1);
    assert.match(box.text(), /FAIL plugin: doc-demo: sdk: /);
  } finally {
    box.dispose();
  }
});

test('doctor outside a plugin folder passes and says so', async () => {
  const box = sandbox();
  try {
    assert.equal(await box.cli(['doctor']), 0, box.text());
    assert.match(box.text(), /no plugin\.json here/);
  } finally {
    box.dispose();
  }
});
