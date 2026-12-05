import assert from 'node:assert/strict';
import test from 'node:test';
import { SLOTS } from '#contracts/src/manifest/validate.mjs';
import { run } from '../src/main.mjs';
import { edit, sandbox, scaffold, waitFor } from './helpers.mjs';

test('test passes on a fresh example plugin and says the slot suite was not run', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'unit-demo');
    assert.equal(await box.cli(['test', project]), 0, box.text());
    assert.match(box.text(), /unit-demo: no slot claimed, slot suite not run/);
  } finally {
    box.dispose();
  }
});

test('test fails when a unit test fails', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'unit-demo');
    edit(project, 'src/index.ts', (text) => text.replace('Hello, ', 'Bye, '));
    assert.equal(await box.cli(['test', project]), 1);
    assert.match(box.text(), /unit-demo: the unit tests failed/);
  } finally {
    box.dispose();
  }
});

test('test runs the payment slot suite against the built bundle and it passes as shipped', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'pay-demo', ['--type', 'payment']);
    assert.equal(await box.cli(['test', project]), 0, box.text());
    assert.match(box.text(), /pay-demo: slot payment: \d+ of \d+ checks passed/);
  } finally {
    box.dispose();
  }
});

test('test fails the slot suite of a slot plugin whose handler breaks the shape', async () => {
  const box = sandbox();
  try {
    const slot = SLOTS.slots.find((item) => item.name === 'cache');
    const project = await scaffold(box, 'cache-demo', ['--slot', 'cache']);
    edit(
      project,
      'src/index.ts',
      (text) => `${text}\nhandlers.${slot.handlers[0]} = async () => ({ broken: true });\n`,
    );
    assert.equal(await box.cli(['test', project]), 1);
    assert.match(box.text(), /cache-demo: slot cache: /);
  } finally {
    box.dispose();
  }
});

test('dev --once loads the plugin and --call runs one handler', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'dev-demo');
    assert.equal(await box.cli(['dev', project, '--once']), 0, box.text());
    assert.match(box.text(), /dev-demo: active \(events:emit\)/);
    box.clear();
    assert.equal(
      await box.cli(['dev', project, '--call', 'hello', '--input', '{"query":{"name":"Ada"}}']),
      0,
      box.text(),
    );
    assert.match(box.text(), /Hello, Ada\./);
  } finally {
    box.dispose();
  }
});

test('dev --once reports a plugin the host refuses, in plain words', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'dev-demo');
    edit(project, 'plugin.json', (text) => text.replace(/"sdk": "[^"]+"/, '"sdk": "^9.0.0"'));
    assert.equal(await box.cli(['dev', project, '--once']), 1);
    assert.match(box.text(), /dev-demo: sdk: .*\^9\.0\.0/);
  } finally {
    box.dispose();
  }
});

test('dev reloads when a file changes and stops on the signal', async () => {
  const box = sandbox();
  try {
    const project = await scaffold(box, 'watch-demo');
    const controller = new AbortController();
    const running = run(['dev', project], { ...box.context(box.root), signal: controller.signal });
    await waitFor(() => box.lines.out.some((line) => /watching/.test(line)), 'the watcher');
    edit(project, 'src/index.ts', (text) => text.replace('Hello, ', 'Howdy, '));
    await waitFor(() => box.lines.out.some((line) => /reload finished/.test(line)), 'the reload');
    controller.abort();
    assert.equal(await running, 0);
    assert.ok(box.lines.out.filter((line) => /watch-demo: active/.test(line)).length >= 2);
  } finally {
    box.dispose();
  }
});
