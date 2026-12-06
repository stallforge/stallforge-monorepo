import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ALPHA_SLOTS, checkSlotCoverage } from './slot-coverage.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function buildFixtureTree(t, { omitSuite, omitPlugin, notRequired, omitSuiteCall } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-cov-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const registrySlots = [
    ...ALPHA_SLOTS.map((name) => ({
      name,
      mode: name === 'payment' || name === 'fulfillment' ? 'multi' : 'exclusive',
    })),
    { name: 'cache', mode: 'exclusive' },
  ];
  writeJson(path.join(root, 'packages/contracts/slots.json'), { format: 1, slots: registrySlots });
  writeJson(path.join(root, 'packages/runtime/image-plugins.json'), {
    format: 1,
    plugins: [{ name: 'database-postgres', sha256: 'abc' }],
  });

  for (const slot of [...ALPHA_SLOTS, 'cache']) {
    if (slot === omitSuite) continue;
    writeText(
      path.join(root, `packages/plugin-sdk/slot-suites/${slot}.suite.mjs`),
      `export default { slot: '${slot}' };\n`,
    );
  }

  const pluginFor = {
    database: { name: 'database-postgres', required: false },
    payment: { name: 'payment-manual', required: true },
    fulfillment: { name: 'shipping-manual', required: true },
    tax: { name: 'tax-manual', required: true },
    notification: { name: 'notification-local', required: true },
    'file-storage': { name: 'file-local', required: true },
  };

  for (const [slot, info] of Object.entries(pluginFor)) {
    if (slot === omitPlugin) continue;
    const required = slot === notRequired ? false : info.required;
    const dir = path.join(root, 'plugins', info.name);
    writeJson(path.join(dir, 'plugin.json'), {
      manifest_version: 0,
      name: info.name,
      version: '0.1.0',
      license: 'Apache-2.0',
      type: slot,
      sdk: '^0.4.0',
      required,
      capabilities: [],
      slots: [{ slot, mode: slot === 'payment' || slot === 'fulfillment' ? 'multi' : 'exclusive' }],
    });
    const testBody =
      slot === omitSuiteCall
        ? `import test from 'node:test';\ntest('noop', () => {});\n`
        : `import { runSlotSuite } from '#sdk/slot-suites';\nrunSlotSuite('${slot}', '.');\n`;
    writeText(path.join(dir, `test/${info.name}.test.ts`), testBody);
  }

  return root;
}

test('passes when all six alpha slots have a suite, an eligible plugin and a suite call', (t) => {
  const root = buildFixtureTree(t);
  const report = checkSlotCoverage(root);
  assert.equal(report.ok, true, report.failures.join('; '));
  assert.deepEqual(report.failures, []);
  assert.equal(report.alpha.length, 6);
  assert.deepEqual(
    report.other.map((entry) => entry.slot),
    ['cache'],
  );
});

test('fails and names the slot when a suite file is missing', (t) => {
  const root = buildFixtureTree(t, { omitSuite: 'tax' });
  const report = checkSlotCoverage(root);
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((line) => line.includes('tax')));
});

test('fails and names the slot when no workspace plugin claims the slot', (t) => {
  const root = buildFixtureTree(t, { omitPlugin: 'notification' });
  const report = checkSlotCoverage(root);
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((line) => line.includes('notification')));
});

test('fails and names the slot when the only claiming plugin is not required', (t) => {
  const root = buildFixtureTree(t, { notRequired: 'payment' });
  const report = checkSlotCoverage(root);
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((line) => line.includes('payment') && /required/i.test(line)));
});

test('fails and names the slot when the plugin test does not import and call the suite runner', (t) => {
  const root = buildFixtureTree(t, { omitSuiteCall: 'fulfillment' });
  const report = checkSlotCoverage(root);
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((line) => line.includes('fulfillment')));
});

test('CLI script exits 1 with slot name on failure and 0 on the real repository once wired', (t) => {
  const failing = buildFixtureTree(t, { notRequired: 'file-storage' });
  const cli = path.join(repoRoot, 'scripts/check-slot-coverage.mjs');
  const failRun = spawnSync('node', [cli, '--root', failing], { encoding: 'utf8' });
  assert.equal(failRun.status, 1);
  assert.match(`${failRun.stdout}\n${failRun.stderr}`, /file-storage/);

  const okRun = spawnSync('node', [cli, '--root', repoRoot], { encoding: 'utf8' });
  assert.equal(okRun.status, 0, `${okRun.stdout}\n${okRun.stderr}`);
});
