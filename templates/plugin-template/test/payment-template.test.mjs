import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PLACEHOLDERS, renderTemplate, templateFiles } from '../src/index.mjs';
import { differences, ROOT } from '../tools/sync-payment.mjs';

const VALUES = Object.fromEntries(PLACEHOLDERS.map((key) => [key, 'x']));
const fixtureRoot = path.join(ROOT, '..', '..', 'packages', 'plugin-sdk', 'fixtures', 'fake-payment');

test('the SDK payment fixture exists in the monorepo', () => {
  assert.ok(fs.existsSync(path.join(fixtureRoot, 'plugin.json')));
});

test('the payment template equals the SDK fixture it mirrors', () => {
  assert.deepEqual(differences(), [], 'run: npm run templates:write');
});

test('the payment template claims the payment slot and has no example-only test', () => {
  const files = templateFiles('payment');
  const manifest = JSON.parse(
    renderTemplate(files.find((file) => file.path === 'plugin.json').text, {
      ...VALUES,
      SDK_RANGE: '^0.4.0',
      PLUGIN_NAME: 'pay-demo',
      LICENSE: 'MIT-0',
    }),
  );
  assert.deepEqual(manifest.slots, [{ slot: 'payment', mode: 'multi' }]);
  assert.equal(manifest.type, 'payment');
  assert.equal(manifest.entry, 'src/index.ts');
  assert.ok(!files.some((file) => file.path === 'test/plugin.test.ts'));
  assert.ok(files.some((file) => file.path === 'test/manifest.test.ts'));
});
