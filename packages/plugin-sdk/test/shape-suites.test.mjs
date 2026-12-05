import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import slots from '#contracts/slots.json' with { type: 'json' };
import { sdkSatisfies } from '#contracts/src/manifest/sdk-range.mjs';
import { validateManifestText } from '#contracts/src/manifest/validate.mjs';
import { SDK_VERSION } from '../src/loader.mjs';
import { defineSuite, runPluginCases, runSlotSuite } from '../src/slot-suite.mjs';
import { referenceDir } from '../tools/lib/reference.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Slots whose reference plugin is still being written. The last reference-plugin task empties this list.
const PENDING = [
  'queue',
  'lock',
  'file-storage',
  'search',
  'database',
  'audit-sink',
  'telemetry-exporter',
  'event-subscriber',
  'fulfillment',
  'tax',
  'notification',
  'login-provider',
  'cdn',
  'exchange-rate',
  'template-engine',
  'media-transform',
  'allocation-strategy',
  'backup-destination',
];
const have = slots.slots.map((slot) => slot.name).filter((name) => !PENDING.includes(name));

test('every suite is shape-driven: handlers, shape and at least one case for all 20 slots', () => {
  assert.equal(slots.slots.length, 20);
  for (const slot of slots.slots) {
    const suite = defineSuite(slot.name);
    assert.ok(Array.isArray(suite.handlers) && suite.handlers.length > 0, slot.name);
    assert.ok(suite.shape && suite.cases.length >= 1, slot.name);
    assert.deepEqual(
      suite.handlers,
      suite.shape.handlers.map((handler) => handler.name),
      slot.name,
    );
  }
  assert.ok(defineSuite('payment').extraCases.length >= 4);
});

test('reference plugins: present, valid, claim their slot with the registry mode, ask for the current sdk', () => {
  for (const name of have) {
    const dir = referenceDir(root, name);
    const checked = validateManifestText(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
    assert.equal(checked.ok, true, `${name}: ${checked.errors.join('; ')}`);
    const registry = slots.slots.find((slot) => slot.name === name);
    assert.ok(
      checked.manifest.slots.some((claim) => claim.slot === name && claim.mode === registry.mode),
      name,
    );
    assert.ok(sdkSatisfies(checked.manifest.sdk, SDK_VERSION), `${name} asks for sdk ${checked.manifest.sdk}`);
    assert.ok(fs.existsSync(path.join(dir, 'index.mjs')), name);
  }
  if (PENDING.length === 0) assert.equal(have.length, 20);
});

test('each reference plugin passes its whole suite, every shape case ran, and nothing is not_run', async () => {
  for (const name of have) {
    const report = await runSlotSuite(name, referenceDir(root, name));
    assert.deepEqual(
      report.results.filter((item) => item.status !== 'pass'),
      [],
      name,
    );
    assert.equal(report.ok, true, name);
    const ids = report.results.filter((item) => item.part === 'plugin').map((item) => item.id);
    for (const kase of defineSuite(name).cases)
      assert.ok(ids.includes(`case:${kase.id}`), `${name}: ${kase.id} did not run`);
  }
});

test('mutation: corrupting the output of any handler makes the suite fail; only payment has unchecked handlers', async () => {
  for (const name of have) {
    const suite = defineSuite(name);
    for (const handler of suite.shape.handlers) {
      const exercised =
        (suite.shape.hand_cases ?? []).includes(handler.name) ||
        suite.shape.cases.some((kase) =>
          kase.steps.some((step) => step.handler === handler.name && step.expect.output !== undefined),
        );
      if (!exercised) {
        assert.equal(name, 'payment', `${name}.${handler.name} is checked by no case`);
        continue;
      }
      const required = Object.keys(handler.output).find((key) => !key.endsWith('?'));
      const results = await runPluginCases(suite, referenceDir(root, name), {
        afterLoad(loaded) {
          const table = loaded.plugin.module.handlers;
          const original = table[handler.name];
          table[handler.name] = async (...args) => {
            const result = structuredClone(await original(...args));
            delete result[required];
            return result;
          };
        },
      });
      assert.ok(
        results.some((item) => item.status === 'fail'),
        `${name}.${handler.name}: corrupting its output was not noticed`,
      );
    }
  }
});

function copyRef(slot, edit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ref-copy-'));
  for (const file of ['plugin.json', 'index.mjs'])
    fs.writeFileSync(
      path.join(dir, file),
      edit(file, fs.readFileSync(path.join(referenceDir(root, slot), file), 'utf8')),
    );
  return dir;
}
const only = (file) => (edit) => (name, text) => (name === file ? edit(text) : text);
const inIndex = only('index.mjs');

test('negative control: a wrong output and a plugin that does not load are found', async () => {
  const wrong = copyRef(
    'cache',
    inIndex((text) => text.replace('found: true', "found: 'yes'")),
  );
  const results = await runPluginCases(defineSuite('cache'), wrong);
  const failed = results.find((item) => item.id === 'case:set-then-get');
  assert.equal(failed.status, 'fail');
  assert.match(failed.message, /step 2 \(get\): the output does not fit the shape: .*found/);
  const broken = copyRef('cache', (file, text) => (file === 'plugin.json' ? '{ not json' : text));
  const loads = await runPluginCases(defineSuite('cache'), broken);
  assert.deepEqual(
    loads.map((item) => [item.id, item.status]),
    [['loads', 'fail']],
  );
});

test('negative control: a wrong error code and a missing rejection are found', {
  skip: PENDING.includes('file-storage') && 'file-storage reference pending',
}, async () => {
  const code = copyRef(
    'file-storage',
    inIndex((text) => text.replace("'not_found'", "'bad_input'")),
  );
  const first = (await runPluginCases(defineSuite('file-storage'), code)).find(
    (item) => item.id === 'case:put-get-list-delete',
  );
  assert.match(first.message, /expected the error not_found but got bad_input/);
  const lax = copyRef(
    'file-storage',
    inIndex((text) => text.replace(".includes('..')", ".includes('never')")),
  );
  const second = (await runPluginCases(defineSuite('file-storage'), lax)).find(
    (item) => item.id === 'case:a-path-that-leaves-the-root-is-refused',
  );
  assert.match(second.message, /expected the error bad_input but the call returned an answer/);
});

test('negative control: a suite with no plugin cases fails, and a suite without a shape is not_run', async () => {
  const suite = defineSuite('cache');
  const noCases = await runPluginCases({ ...suite, cases: [] }, referenceDir(root, 'cache'));
  assert.ok(noCases.some((item) => item.id === 'has-plugin-cases' && item.status === 'fail'));
  const pending = await runPluginCases(
    { ...suite, handlers: null, shape: null, cases: [] },
    referenceDir(root, 'cache'),
  );
  assert.deepEqual(
    pending.map((item) => [item.id, item.status]),
    [['shape', 'not_run']],
  );
  assert.match(pending[0].message, /shape pending/);
  const report = await runSlotSuite('cache', referenceDir(root, 'cache'), {
    afterLoad(loaded) {
      loaded.plugin.module.handlers.get = async () => ({});
    },
  });
  assert.equal(report.ok, false);
  assert.ok(report.results.some((item) => item.part === 'host' && item.status === 'pass'));
});
